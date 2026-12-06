from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import csv
from io import StringIO

from openpyxl import Workbook, load_workbook
import pytest
from sqlalchemy import func, select

from app.models.saas import Card, SyncLog, User, Workspace
from app.models.supplier_import import SupplierImport, SupplierImportRow
from app.services import supplier_files, supplier_queue
from app.services.plans import PLANS
from test_saas import environment, login, product, register_user


@pytest.fixture
def imports(environment, monkeypatch):
    client, factory = environment
    monkeypatch.setattr(supplier_queue, "SessionLocal", factory)
    identity = register_user(client, factory)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    return client, factory, base


def upload(client, base, text="Артикул;Назва;Ціна\n00001;Футболка;120,50\n", filename="supplier.csv", **fields):
    raw = text.encode("utf-8-sig") if isinstance(text, str) else text
    response = client.post(base + "/supplier-imports", data={"supplier_name": "Постачальник Тест", **fields}, files={"file": (filename, raw)})
    assert response.status_code == 201, response.text
    return response.json()


def preview(client, base, job, **options):
    response = client.post(base + "/supplier-imports/" + job["id"] + "/preview", json={"mapping": job["mapping"], **options})
    assert response.status_code == 200, response.text
    return response.json()


def start(client, base, job, **options):
    return client.post(base + "/supplier-imports/" + job["id"] + "/start", json={"revision": job["revision"], "request_key": "supplier-operation-001", **options})


def drain():
    for _ in range(400):
        if not supplier_queue.process_one():
            return
    raise AssertionError("Import worker did not finish")


def test_preview_is_read_only_until_explicit_start_and_preserves_identifiers(imports):
    client, factory, base = imports
    job = upload(client, base)
    assert job["mapping"] == {"sku": "c0", "title": "c1", "price": "c2"}
    job = preview(client, base, job)
    assert job["summary"] == {"create": 1, "update": 0, "skip": 0, "error": 0}
    assert client.get(base + "/products").json()["total"] == 0
    response = start(client, base, job)
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "queued"
    drain()
    result = client.get(base + "/supplier-imports/" + job["id"]).json()
    assert result["status"] == "completed" and result["done"] == result["created"] == 1
    card = client.get(base + "/products").json()["items"][0]
    assert card["sku"] == "00001" and card["price"] == "120.50" and card["status"] == "draft"
    assert start(client, base, job).json()["status"] == "completed"
    drain()
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(Card)) == 1
        event = db.scalar(select(SyncLog).where(SyncLog.destination == "supplier_import"))
        assert event.status == "success" and event.snapshot["sku"] == "00001"
        assert db.get(Workspace, job["id"]) is None
    assert client.get(base + "/supplier-imports").json()["active"] is None


def test_partial_errors_duplicates_and_csv_report_have_original_rows(imports):
    client, factory, base = imports
    job = upload(client, base, "Артикул;Назва;Ціна\nOK;Валідний;20\nBAD;Помилка;не число\nDUP;Дублікат 1;10\nDUP;Дублікат 2;15\n")
    job = preview(client, base, job)
    assert job["summary"] == {"create": 1, "update": 0, "skip": 0, "error": 3}
    assert start(client, base, job, skip_invalid=False).status_code == 409
    assert start(client, base, job).status_code == 200
    drain()
    detail = client.get(base + "/supplier-imports/" + job["id"]).json()
    assert detail["created"] == 1 and detail["errors"] == 3 and detail["done"] == 4
    rows = client.get(base + "/supplier-imports/" + job["id"] + "/rows?errors_only=true").json()
    assert rows["total"] == 3 and rows["items"][0]["sku"] == "BAD"
    report = client.get(base + "/supplier-imports/" + job["id"] + "/report?errors_only=true")
    records = list(csv.reader(StringIO(report.content.decode("utf-8-sig")), delimiter=";"))
    assert len(records) == 4 and records[1][0] == "BAD" and "Ціна" in records[1][-1]
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(SyncLog).where(SyncLog.destination == "supplier_import", SyncLog.status == "error")) == 3


def test_upsert_preserves_unmapped_and_blank_values_and_resets_review(imports):
    client, factory, base = imports
    original = client.post(base + "/products", json=product("UPDATE", attributes={"material": "Cotton"}, image_urls=["https://example.com/original.jpg"])).json()
    client.post(base + "/products/confirm", json={"card_ids": [original["id"]]})
    with factory() as db:
        db.get(Card, original["id"]).prom_product_id = "123"
        db.commit()
    job = upload(client, base, "sku;name;price;description;brand;picture\nUPDATE;;1 200,50;;Brand;\nNEW;Новий товар;20;;;https://example.com/one.jpg|https://example.com/two.jpg\n")
    job = preview(client, base, job, mode="upsert")
    assert job["summary"] == {"create": 1, "update": 1, "skip": 0, "error": 0}
    assert start(client, base, job).status_code == 200
    drain()
    with factory() as db:
        card = db.get(Card, original["id"])
        assert str(card.price) == "1200.50" and card.description == original["description"] and card.title == original["title"]
        assert card.image_urls == ["https://example.com/original.jpg"] and card.prom_product_id == "123"
        assert card.attributes == {"material": "Cotton", "brand": "Brand"}
        assert card.status == "draft" and card.version == 3
        workspace = db.get(Workspace, card.workspace_id)
        assert workspace.product_count == 2
        new = db.scalar(select(Card).where(Card.sku == "NEW"))
        assert len(new.image_urls) == 2


def test_version_conflict_does_not_overwrite_a_reviewed_change(imports):
    client, _, base = imports
    original = client.post(base + "/products", json=product("SAME")).json()
    job = preview(client, base, upload(client, base, "sku;name;price\nSAME;Імпортована назва;22\n"), mode="upsert")
    changed = client.put(base + "/products/" + original["id"], json={**product("SAME", title="Ручна назва"), "version": original["version"]})
    assert changed.status_code == 200
    assert start(client, base, job).status_code == 200
    drain()
    card = client.get(base + "/products").json()["items"][0]
    assert card["title"] == "Ручна назва"
    rows = client.get(base + "/supplier-imports/" + job["id"] + "/rows").json()["items"]
    assert rows[0]["status"] == "error" and "після перегляду" in rows[0]["message"]


def test_create_and_update_only_modes_do_not_change_other_skus(imports):
    client, _, base = imports
    client.post(base + "/products", json=product("EXISTS"))
    job = preview(client, base, upload(client, base, "sku;name;price\nEXISTS;Інша назва;10\nNEW;Новий;12\n"))
    assert job["summary"]["skip"] == 1
    assert start(client, base, job).status_code == 200
    drain()
    job2 = preview(client, base, upload(client, base, "sku;price\nEXISTS;55\nMISSING;70\n"), mode="update_only")
    assert job2["summary"] == {"create": 0, "update": 1, "skip": 1, "error": 0}
    assert start(client, base, job2, request_key="supplier-operation-002").status_code == 200
    drain()
    cards = {card["sku"]: card for card in client.get(base + "/products").json()["items"]}
    assert len(cards) == 2 and cards["EXISTS"]["title"] == "Біла футболка" and cards["EXISTS"]["price"] == "55.00"


def test_quota_is_checked_at_start_and_again_during_processing(imports, monkeypatch):
    client, factory, base = imports
    monkeypatch.setitem(PLANS["LITE"], "sku_limit", 2)
    job = preview(client, base, upload(client, base, "sku;name\nA;Товар A\nB;Товар B\nC;Товар C\n"))
    assert start(client, base, job).status_code == 409
    job2 = preview(client, base, upload(client, base, "sku;name\nA;Товар A\nB;Товар B\n"))
    assert start(client, base, job2).status_code == 200
    client.post(base + "/products", json=product("MANUAL"))
    drain()
    result = client.get(base + "/supplier-imports/" + job2["id"]).json()
    assert result["created"] == 1 and result["errors"] == 1
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(Card)) == 2
        assert db.scalar(select(Workspace.product_count)) == 2


def test_chunk_restart_cancel_and_concurrent_workers_do_not_duplicate_products(imports, monkeypatch):
    client, factory, base = imports
    monkeypatch.setattr(supplier_queue, "CHUNK_SIZE", 2)
    text = "sku;name\n" + "\n".join(f"ROW-{index};Товар {index}" for index in range(7))
    job = preview(client, base, upload(client, base, text))
    assert start(client, base, job).status_code == 200
    assert supplier_queue.process_one()
    assert client.get(base + "/supplier-imports/" + job["id"]).json()["done"] == 2
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda _: drain(), range(2)))
    result = client.get(base + "/supplier-imports/" + job["id"]).json()
    assert result["status"] == "completed" and result["created"] == 7
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(Card)) == 7
        assert db.scalar(select(Workspace.product_count)) == 7
        assert db.scalar(select(func.count()).select_from(SyncLog).where(SyncLog.destination == "supplier_import")) == 7
    job2 = preview(client, base, upload(client, base, text.replace("ROW-", "CANCEL-")))
    assert start(client, base, job2, request_key="supplier-operation-002").status_code == 200
    assert supplier_queue.process_one()
    stopped = client.post(base + "/supplier-imports/" + job2["id"] + "/cancel").json()
    assert stopped["status"] == "cancelled" and stopped["done"] == 2
    assert not supplier_queue.process_one()
    assert client.get(base + "/products").json()["total"] == 9


def test_revoked_user_stops_queued_work_and_mapping_revision_is_enforced(imports):
    client, factory, base = imports
    job = preview(client, base, upload(client, base))
    assert start(client, base, job, revision=job["revision"] + 1).status_code == 409
    assert start(client, base, job).status_code == 200
    with factory() as db:
        db.scalar(select(User)).is_active = False
        db.commit()
    drain()
    with factory() as db:
        assert db.get(SupplierImport, job["id"]).status == "failed"
        assert db.scalar(select(func.count()).select_from(Card)) == 0


def test_guest_foreign_workspace_and_unknown_column_are_rejected(environment):
    client, factory = environment
    guest = login(client)
    guest_base = "/api/v1/workspaces/" + guest["workspaces"][0]["id"]
    assert client.get(guest_base + "/supplier-imports").status_code == 403
    client.post("/api/v1/auth/logout")
    first = register_user(client, factory)
    base = "/api/v1/workspaces/" + first["workspaces"][0]["id"]
    job = upload(client, base)
    assert client.post(base + "/supplier-imports/" + job["id"] + "/preview", json={"mapping": {"sku": "c999", "title": "c1"}}).status_code == 422
    client.post("/api/v1/auth/logout")
    other = register_user(client, factory, "other@example.com")
    other_base = "/api/v1/workspaces/" + other["workspaces"][0]["id"]
    for suffix in ("", "/rows", "/report"):
        assert client.get(other_base + "/supplier-imports/" + job["id"] + suffix).status_code == 404
    assert client.get(base + "/supplier-imports").status_code == 404


def test_source_report_cannot_execute_a_csv_formula_and_draft_deletion_is_scoped(imports):
    client, _, base = imports
    job = upload(client, base, 'sku;name;notes\nSAFE;Товар;"=HYPERLINK(""x"")"\n')
    job = preview(client, base, job)
    report = client.get(base + "/supplier-imports/" + job["id"] + "/report").content.decode("utf-8-sig")
    assert "'=HYPERLINK" in report
    workbook_response = client.get(base + "/supplier-imports/" + job["id"] + "/report?format=xlsx")
    workbook = load_workbook(BytesIO(workbook_response.content))
    assert workbook.active["C2"].value == '=HYPERLINK("x")' and workbook.active["C2"].data_type == "s"
    assert workbook.active["A2"].value == "SAFE" and workbook.active.freeze_panes == "A2"
    workbook.close()
    assert client.delete(base + "/supplier-imports/" + job["id"]).status_code == 200
    assert client.get(base + "/supplier-imports/" + job["id"]).status_code == 404
    assert client.get(base + "/supplier-imports/template").status_code == 200


def test_csv_xlsx_and_yml_parsers_are_bounded_and_preserve_data():
    # A CSV control character must not make the correction XLSX impossible to serialize.
    with pytest.raises(supplier_files.FileError, match="керівні символи"):
        supplier_files.parse_file(b"sku;name\nSAFE;bad\x01value\n", "price.csv")
    csv_data = "Артикул;Назва;Ціна\n00012;Товар;12,50\n".encode("cp1251")
    assert supplier_files.parse_file(csv_data, "price.csv").rows[0].values[0] == "00012"
    assert supplier_files.parse_file(csv_data.decode("cp1251").encode("utf-16"), "price.csv").rows[0].values[1] == "Товар"
    book = Workbook()
    book.active.append(["SKU", "Name", "Price", "Ignored formula"])
    book.active.append([12, "Товар", "=1+2", "=5+6"])
    book.active["A2"].number_format = "00000"
    data = BytesIO()
    book.save(data)
    book.close()
    parsed = supplier_files.parse_file(data.getvalue(), "price.xlsx")
    assert parsed.rows[0].values[0] == "00012" and "c2" in parsed.rows[0].errors
    xml = b'<yml_catalog><shop><categories><category id="1">Category</category></categories><offers><offer id="12"><vendorCode>00012</vendorCode><name>Product</name><price>12</price><currencyId>UAH</currencyId><categoryId>1</categoryId><picture>https://example.com/1.jpg</picture><picture>https://example.com/2.jpg</picture></offer></offers></shop></yml_catalog>'
    result = supplier_files.parse_file(xml, "price.yml")
    columns = {column["label"]: index for index, column in enumerate(result.columns)}
    assert result.rows[0].values[columns["categoryId"]] == "Category"
    assert len(result.rows[0].values[columns["picture"]].splitlines()) == 2


def test_large_import_is_processed_in_multiple_atomic_chunks(imports):
    client, factory, base = imports
    text = "sku;name;price\n" + "\n".join(f"BULK-{index:05d};Товар {index};19,95" for index in range(537))
    job = preview(client, base, upload(client, base, text))
    assert job["summary"]["create"] == 537
    assert start(client, base, job).status_code == 200
    assert supplier_queue.process_one()
    partial = client.get(base + "/supplier-imports/" + job["id"]).json()
    assert partial["status"] == "processing" and partial["done"] == 100
    drain()
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(Card)) == 537
        assert db.scalar(select(Workspace.product_count)) == 537
        assert db.get(SupplierImport, job["id"]).created == 537


def test_replayed_start_cannot_change_the_reviewed_revision_or_error_policy(imports):
    client, _, base = imports
    job = preview(client, base, upload(client, base))
    assert start(client, base, job).status_code == 200
    assert start(client, base, job, revision=job["revision"] + 1).status_code == 409
    assert start(client, base, job, skip_invalid=False).status_code == 409
    drain()
    report = client.get(base + "/supplier-imports/" + job["id"] + "/report?format=xlsx")
    workbook = load_workbook(BytesIO(report.content))
    assert workbook.active["A2"].value == "00001"
    assert workbook.active["A2"].fill.fgColor.rgb.endswith("DCFCE7")
    workbook.close()


def test_import_migration_is_repeatable_and_preserves_existing_accounts(tmp_path, monkeypatch):
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, inspect, text
    from app.config import PROJECT_ROOT, settings
    path = tmp_path / "pre-import.db"
    monkeypatch.setattr(settings, "database_url", "sqlite:///" + path.as_posix())
    config = Config(str(PROJECT_ROOT / "alembic.ini"))
    command.upgrade(config, "20261017_03")
    engine = create_engine(settings.database_url)
    with engine.begin() as db:
        db.execute(text("INSERT INTO saas_users (id,email,full_name,is_guest,onboarded,created_at) VALUES ('u','keep@example.com','Keep account',0,1,CURRENT_TIMESTAMP)"))
    command.upgrade(config, "head")
    command.upgrade(config, "head")
    with engine.connect() as db:
        assert inspect(db).has_table("saas_supplier_import_rows")
        assert db.execute(text("SELECT email FROM saas_users WHERE id='u'")).scalar_one() == "keep@example.com"
        assert any(fk["referred_table"] == "saas_supplier_imports" for fk in inspect(db).get_foreign_keys("saas_supplier_import_rows"))
    engine.dispose()


@pytest.mark.parametrize("raw, filename", [
    (b"", "price.csv"), (b"not excel", "price.xlsx"), (b"not xml", "price.xml"),
    (b"a;b\n1;2", "price.xls"), (b'<!DOCTYPE x [<!ENTITY a "attack">]><x>&a;</x>', "price.xml"),
    (b"a;" * (supplier_files.MAX_COLUMNS + 1) + b"\n1;2", "price.csv"),
])
def test_bad_supplier_files_are_rejected(raw, filename):
    with pytest.raises(supplier_files.FileError):
        supplier_files.parse_file(raw, filename)
