import asyncio
from io import BytesIO

from fastapi import UploadFile
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database.base import Base
from app.models.product import Product
from app.services.exporter.foks_exporter import FoksExporter
from app.services.importer.xlsx_importer import XlsxImporter
from app.api.routes import (
    ActivityLogCreate,
    GoogleSheetsRequest,
    approve_product,
    catalog_product_payload,
    create_activity,
    download_product_template,
    export_approved,
    get_product,
    import_google_sheet,
    list_activity,
    persist_product_records,
    prune_demo_products,
    upload_file,
)
from app.services.integrations.google_sheets import GoogleSheetsIntegration


def make_test_db():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine)()


def test_import_csv_bytes():
    csv_content = "sku,brand,name\nSKU-1,BrandA,Product 1\nSKU-2,BrandB,Product 2\n"
    importer = XlsxImporter()
    records = importer.import_file(BytesIO(csv_content.encode("utf-8-sig")))
    assert len(records) == 2
    assert records[0]["sku"] == "SKU-1"
    assert records[1]["brand"] == "BrandB"


def test_import_csv_normalizes_ukrainian_headers_and_numbers():
    csv_content = 'Артикул,Назва,Бренд,Ціна,Залишок,Категорія\nA-1,Лампа,Acme,"1 250,50",4,Світло\n'
    records = XlsxImporter().import_file(BytesIO(csv_content.encode("utf-8-sig")))

    assert records == [{
        "sku": "A-1",
        "name": "Лампа",
        "brand": "Acme",
        "price": "1 250,50",
        "stock": "4",
        "category": "Світло",
    }]


def test_import_xlsx_normalizes_ukrainian_headers():
    from openpyxl import Workbook

    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["Артикул", "Назва", "Бренд", "Ціна", "Залишок"])
    sheet.append(["A-1", "Лампа", "Acme", 1250.5, 4])
    buffer = BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    records = XlsxImporter().import_file(buffer)

    assert records == [{"sku": "A-1", "name": "Лампа", "brand": "Acme", "price": 1250.5, "stock": 4}]


def test_import_xlsx_normalizes_reference_sheet_headers_and_dimensions():
    from openpyxl import Workbook

    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["Артикул", "Штрих код", "Наименование", "Высота шт., см", "Ширина шт., см", "Длина шт., см", "Вес шт. кг."])
    sheet.append([1364, "8011439013648", "Подовжувач Electraline", 8, 18, 18, 1.68])
    buffer = BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    records = XlsxImporter().import_file(buffer)
    db = make_test_db()
    persist_product_records(records, db)
    product = db.query(Product).one()

    assert product.sku == "1364"
    assert product.ean == "8011439013648"
    assert product.name == "Подовжувач Electraline"
    assert (product.height_cm, product.width_cm, product.length_cm, product.weight_kg) == (8, 18, 18, 1.68)
    assert catalog_product_payload(db)[0]["weight_kg"] == 1.68
    db.close()


def test_prune_demo_products_removes_fake_catalog_entries():
    db = make_test_db()
    db.add(Product(sku="TEST-002", brand="Demo", name="Test product", status="IMPORTED"))
    db.commit()

    prune_demo_products(db)

    assert db.query(Product).filter(Product.sku == "TEST-002").count() == 0
    db.close()


def test_activity_log_persists_and_returns_events_in_time_order():
    db = make_test_db()

    create_activity(ActivityLogCreate(level="info", message="Імпортовано 4 товари"), db)
    create_activity(ActivityLogCreate(level="warning", message="Google Sheets не підключено"), db)
    events = list_activity(limit=10, db=db)

    assert [event["payload"] for event in events] == [
        "Імпортовано 4 товари",
        "Google Sheets не підключено",
    ]
    assert events[0]["type"] == "status"
    assert events[1]["level"] == "warning"
    db.close()


def test_upload_imports_all_rows():
    db = make_test_db()
    content = "sku,name\n" + "".join(f"SKU-{index},Product {index}\n" for index in range(1, 5))

    result = asyncio.run(upload_file(UploadFile(filename="products.csv", file=BytesIO(content.encode())), db))

    assert result["count"] == 4
    assert db.query(Product).count() == 4
    db.close()


def test_import_updates_existing_product_instead_of_duplicating():
    db = make_test_db()
    first = persist_product_records([{"sku": "A-1", "name": "Old name", "price": "100"}], db)
    second = persist_product_records([{"sku": "A-1", "name": "New name", "price": "1 250,50"}], db)
    product = db.query(Product).one()

    assert first == {"created": 1, "updated": 0, "skipped": 0, "count": 1}
    assert second == {"created": 0, "updated": 1, "skipped": 0, "count": 1}
    assert product.name == "New name"
    assert product.price == 1250.5
    db.close()


def test_general_export_uses_catalog_while_rozetka_requires_approval():
    db = make_test_db()
    db.add_all([
        Product(sku="IMPORTED-1", name="Not reviewed", status="IMPORTED"),
        Product(sku="APPROVED-1", name="Ready", status="APPROVED"),
    ])
    db.commit()

    assert len(catalog_product_payload(db)) == 2
    assert [product["sku"] for product in catalog_product_payload(db, approved_only=True)] == ["APPROVED-1"]
    db.close()


def test_approve_product_marks_item_ready_for_rozetka_export():
    db = make_test_db()
    product = Product(sku="READY-1", name="Review me", status="IMPORTED")
    db.add(product)
    db.commit()

    result = approve_product(product.id, db)

    assert result == {"status": "ok", "product_id": product.id}
    assert catalog_product_payload(db, approved_only=True)[0]["sku"] == "READY-1"
    db.close()


def test_google_sheets_import_uses_same_product_upsert(monkeypatch):
    db = make_test_db()
    monkeypatch.setattr(
        GoogleSheetsIntegration,
        "import_records",
        lambda self, spreadsheet_id, worksheet: [{"sku": "GS-1", "name": "Sheet item", "stock": 3}],
    )

    result = import_google_sheet(
        GoogleSheetsRequest(spreadsheet_url="https://docs.google.com/spreadsheets/d/" + "a" * 30 + "/edit", worksheet="Products"),
        db,
    )

    assert result["created"] == 1
    assert db.query(Product).one().name == "Sheet item"
    db.close()


def test_google_sheet_url_parsing_and_missing_credentials(monkeypatch):
    monkeypatch.delenv("GOOGLE_APPLICATION_CREDENTIALS", raising=False)

    spreadsheet_id = GoogleSheetsIntegration.spreadsheet_id_from_url(
        "https://docs.google.com/spreadsheets/d/" + "b" * 30 + "/edit#gid=0"
    )

    assert spreadsheet_id == "b" * 30
    assert GoogleSheetsIntegration.status()["configured"] is False


def test_google_sheets_export_creates_tab_and_replaces_values(monkeypatch):
    class FakeRequest:
        def __init__(self, value=None):
            self.value = value

        def execute(self):
            return self.value or {}

    class FakeValues:
        def __init__(self):
            self.cleared = []
            self.updated = []

        def clear(self, **kwargs):
            self.cleared.append(kwargs)
            return FakeRequest()

        def update(self, **kwargs):
            self.updated.append(kwargs)
            return FakeRequest()

    class FakeSheetsApi:
        def __init__(self):
            self.value_api = FakeValues()
            self.added_tabs = []

        def get(self, **kwargs):
            return FakeRequest({"sheets": []})

        def batchUpdate(self, **kwargs):
            self.added_tabs.append(kwargs)
            return FakeRequest()

        def values(self):
            return self.value_api

    fake_api = FakeSheetsApi()
    monkeypatch.setattr(GoogleSheetsIntegration, "_api", classmethod(lambda cls: fake_api))
    count = GoogleSheetsIntegration().export_records(
        "s" * 30,
        "Products",
        [{"sku": "SKU-1", "name": "Lamp", "height_cm": 8, "width_cm": 18, "length_cm": 20, "weight_kg": 1.68, "approved_attributes": {"Color": "Black"}}],
    )

    assert count == 1
    assert fake_api.added_tabs[0]["body"]["requests"][0]["addSheet"]["properties"]["title"] == "Products"
    assert fake_api.value_api.cleared[0]["range"] == "'Products'!A:ZZ"
    assert fake_api.value_api.updated[0]["body"]["values"][0][-1] == "Color"
    assert fake_api.value_api.updated[0]["body"]["values"][1][-1] == "Black"
    assert fake_api.value_api.updated[0]["body"]["values"][0][:7] == [
        "Артикул", "Штрих код", "Наименование", "Высота шт., см", "Ширина шт., см", "Длина шт., см", "Вес шт. кг."
    ]
    assert fake_api.value_api.updated[0]["body"]["values"][1][:7] == [
        "SKU-1", "", "Lamp", 8, 18, 20, 1.68
    ]


def test_product_details_do_not_create_fake_suggestions():
    db = make_test_db()
    product = Product(sku="REAL-1", name="Real product", status="IMPORTED")
    db.add(product)
    db.commit()

    result = get_product(product.id, db)

    assert result.attributes == []
    assert result.ai_suggestions == []
    db.close()


def test_excel_export_includes_catalog_fields(tmp_path):
    from openpyxl import load_workbook

    path = FoksExporter(tmp_path).export_products(
        [{"sku": "SKU-1", "offer_id": "OFFER-1", "name": "Lamp", "price": 250, "stock": 4, "height_cm": 8, "width_cm": 18, "length_cm": 20, "weight_kg": 1.68}]
    )
    sheet = load_workbook(path, read_only=True).active

    assert path.name.startswith("SKU_PRIM_READY_")
    assert list(next(sheet.iter_rows(values_only=True)))[:14] == [
        "sku", "offer_id", "ean", "brand", "name", "price", "stock",
        "height_cm", "width_cm", "length_cm", "weight_kg", "category",
        "description", "image_url",
    ]
    assert list(next(sheet.iter_rows(min_row=2, values_only=True)))[:14] == [
        "SKU-1", "OFFER-1", None, None, "Lamp", 250, 4, 8, 18, 20, 1.68, None, None, None
    ]


def test_excel_export_route_returns_download_for_imported_products(tmp_path, monkeypatch):
    db = make_test_db()
    db.add(Product(sku="NEW-1", name="Just imported", status="IMPORTED"))
    db.commit()
    exporter = FoksExporter(tmp_path)
    monkeypatch.setattr("app.api.routes.FoksExporter", lambda: exporter)

    response = export_approved("excel", db)

    assert response.filename.startswith("SKU_PRIM_READY_")
    assert response.path.suffix == ".xlsx"
    db.close()


def test_product_import_template_route_returns_expected_headers(tmp_path, monkeypatch):
    from openpyxl import load_workbook

    monkeypatch.setattr("app.api.routes.FoksExporter", lambda: FoksExporter(tmp_path))

    response = download_product_template()
    headers = list(next(load_workbook(response.path, read_only=True).active.iter_rows(values_only=True)))

    assert response.filename == "SKU_PRIM_IMPORT_TEMPLATE.xlsx"
    assert headers == ["sku", "offer_id", "ean", "brand", "name", "price", "stock", "height_cm", "width_cm", "length_cm", "weight_kg", "category", "description", "image_url"]
