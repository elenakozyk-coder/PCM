from __future__ import annotations

from pathlib import Path
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4
from io import BytesIO

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, Body, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.product import Product, ProductAttribute
from app.models.ai_suggestion import AiSuggestion
from app.models.activity_log import ActivityLog
from app.schemas.product import ProductRead, ProductDetail
from app.services.ai.base import LocalAIProvider
from app.services.importer.xlsx_importer import XlsxImporter
from app.services.exporter.foks_exporter import FoksExporter
from app.services.exporter.rozetka_exporter import RozetkaExporter
from app.services.integrations.google_sheets import GoogleSheetsIntegration, GoogleSheetsNotConfigured

router = APIRouter(prefix="/api")


class GoogleSheetsRequest(BaseModel):
    spreadsheet_url: str = Field(min_length=1, max_length=500)
    worksheet: str = Field(default="Products", min_length=1, max_length=100)


class ActivityLogCreate(BaseModel):
    level: str = Field(default="info", pattern="^(info|warning|critical|error)$")
    message: str = Field(min_length=1, max_length=500)


def persist_product_records(records: list[dict[str, Any]], db: Session) -> dict[str, int]:
    existing_products = db.query(Product).all()
    by_sku = {product.sku.strip().casefold(): product for product in existing_products if product.sku and product.sku.strip()}
    by_offer_id = {
        product.offer_id.strip().casefold(): product
        for product in existing_products
        if product.offer_id and product.offer_id.strip()
    }
    created = 0
    updated = 0
    skipped = 0

    for item in records:
        sku = str(item.get("sku") or "").strip()
        offer_id = str(item.get("offer_id") or "").strip()
        if not any(str(item.get(field) or "").strip() for field in ("sku", "offer_id", "name")):
            skipped += 1
            continue

        product = by_sku.get(sku.casefold()) if sku else None
        if product is None and offer_id:
            product = by_offer_id.get(offer_id.casefold())
        if product is None:
            product = Product(status="IMPORTED")
            db.add(product)
            created += 1
        else:
            updated += 1

        product.sku = sku or product.sku
        product.offer_id = offer_id or product.offer_id
        product.ean = str(item.get("ean") or product.ean or "")
        product.brand = str(item.get("brand") or product.brand or "")
        product.name = str(item.get("name") or product.name or "")
        product.description = str(item.get("description") or product.description or "")
        product.category = str(item.get("category") or product.category or "")
        product.supplier_url = str(item.get("supplier_url") or product.supplier_url or "")
        product.image_url = str(item.get("image_url") or product.image_url or "")

        price = item.get("price")
        if price not in (None, ""):
            try:
                product.price = float(str(price).strip().replace(" ", "").replace(",", "."))
            except ValueError:
                pass
        stock = item.get("stock")
        if stock not in (None, ""):
            try:
                product.stock = int(float(str(stock).strip().replace(" ", "").replace(",", ".")))
            except ValueError:
                pass
        for field in ("height_cm", "width_cm", "length_cm", "weight_kg"):
            value = item.get(field)
            if value not in (None, ""):
                try:
                    setattr(product, field, float(str(value).strip().replace(" ", "").replace(",", ".")))
                except ValueError:
                    pass

        if sku:
            by_sku[sku.casefold()] = product
        if offer_id:
            by_offer_id[offer_id.casefold()] = product

    db.commit()
    return {"created": created, "updated": updated, "skipped": skipped, "count": created + updated}


def catalog_product_payload(db: Session, approved_only: bool = False) -> list[dict[str, Any]]:
    query = db.query(Product)
    if approved_only:
        query = query.filter(Product.status == "APPROVED")
    products = query.all()
    payload = []
    for product in products:
        approved_attrs = {
            attribute.name: attribute.approved_value
            for attribute in product.attributes
            if attribute.approved_value
        }
        payload.append(
            {
                "sku": product.sku,
                "offer_id": product.offer_id,
                "ean": product.ean,
                "brand": product.brand,
                "name": product.name,
                "price": product.price,
                "stock": product.stock,
                "height_cm": product.height_cm,
                "width_cm": product.width_cm,
                "length_cm": product.length_cm,
                "weight_kg": product.weight_kg,
                "category": product.category,
                "description": product.description,
                "image_url": product.image_url or "",
                "approved_attributes": approved_attrs,
            }
        )
    return payload


def prune_demo_products(db: Session) -> int:
    demo_filters = [
        Product.sku.ilike("TEST-%"),
        Product.sku.ilike("DEMO-%"),
        Product.name.ilike("Test product%"),
        Product.name.ilike("Demo%"),
        Product.name.ilike("Example%"),
        Product.brand.ilike("Demo%"),
        Product.brand.ilike("Test%"),
    ]
    demo_products = db.query(Product).filter(or_(*demo_filters)).all()
    for product in demo_products:
        db.delete(product)
    db.commit()
    return len(demo_products)


@router.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/activity")
def list_activity(limit: int = Query(default=30, ge=1, le=100), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    events = (
        db.query(ActivityLog)
        .order_by(ActivityLog.created_at.desc(), ActivityLog.id.desc())
        .limit(limit)
        .all()
    )
    return [
        {
            "id": event.id,
            "level": event.level,
            "type": "error" if event.level in {"error", "critical"} else "status",
            "payload": event.message,
            "created_at": event.created_at.isoformat() if event.created_at else None,
        }
        for event in reversed(events)
    ]


@router.post("/activity")
def create_activity(payload: ActivityLogCreate, db: Session = Depends(get_db)) -> dict[str, Any]:
    event = ActivityLog(level=payload.level, message=payload.message.strip())
    if not event.message:
        raise HTTPException(status_code=422, detail="message cannot be empty")
    db.add(event)
    db.commit()
    db.refresh(event)
    return {
        "id": event.id,
        "level": event.level,
        "message": event.message,
        "created_at": event.created_at.isoformat() if event.created_at else datetime.now(UTC).replace(tzinfo=None).isoformat(),
    }


@router.get("/dashboard")
def dashboard(db: Session = Depends(get_db)) -> dict[str, Any]:
    products = db.query(Product).all()
    return {
        "total": len(products),
        "processed_ai": sum(1 for product in products if product.ai_suggestions),
        "ready": sum(1 for product in products if product.status in {"APPROVED", "EXPORT_READY", "EXPORTED"}),
        "pending_review": sum(1 for product in products if product.status in {"IMPORTED", "READY_FOR_REVIEW", "CONFLICT"}),
        "missing_data": sum(1 for product in products if not product.name or not product.brand),
        "conflicts": sum(1 for product in products if product.status == "CONFLICT"),
        "errors": sum(1 for product in products if product.status == "ERROR"),
    }


@router.get("/products", response_model=list[ProductRead])
def list_products(db: Session = Depends(get_db)) -> list[Product]:
    return db.query(Product).all()


@router.get("/templates/products.xlsx")
def download_product_template() -> FileResponse:
    path = FoksExporter().export_products([], filename="SKU_PRIM_IMPORT_TEMPLATE.xlsx")
    return FileResponse(
        path,
        filename=Path(path).name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@router.get("/products/{product_id}", response_model=ProductDetail)
def get_product(product_id: int, db: Session = Depends(get_db)) -> Product:
    product = db.query(Product).filter(Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    return product


@router.post("/upload")
async def upload_file(file: UploadFile = File(...), db: Session = Depends(get_db)) -> dict[str, Any]:
    if not file.filename:
        raise HTTPException(status_code=400, detail="No file selected")

    try:
        file_bytes = await file.read()
        importer = XlsxImporter()
        records = importer.import_file(BytesIO(file_bytes))
    except Exception as exc:  # pragma: no cover - MVP safety
        raise HTTPException(status_code=400, detail=f"Unable to read file: {exc}") from exc

    result = persist_product_records(records, db)
    return {"status": "ok", **result}


@router.get("/integrations/google-sheets/status")
def google_sheets_status() -> dict[str, Any]:
    return GoogleSheetsIntegration.status()


@router.post("/integrations/google-sheets/import")
def import_google_sheet(payload: GoogleSheetsRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    try:
        spreadsheet_id = GoogleSheetsIntegration.spreadsheet_id_from_url(payload.spreadsheet_url)
        records = GoogleSheetsIntegration().import_records(spreadsheet_id, payload.worksheet)
        result = persist_product_records(records, db)
    except GoogleSheetsNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Помилка Google Sheets API: {exc}") from exc
    return {"status": "ok", **result}


@router.post("/integrations/google-sheets/export")
def export_google_sheet(payload: GoogleSheetsRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    products = catalog_product_payload(db)
    if not products:
        raise HTTPException(status_code=400, detail="Немає підтверджених товарів для експорту")
    try:
        spreadsheet_id = GoogleSheetsIntegration.spreadsheet_id_from_url(payload.spreadsheet_url)
        count = GoogleSheetsIntegration().export_records(spreadsheet_id, payload.worksheet, products)
    except GoogleSheetsNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Помилка Google Sheets API: {exc}") from exc
    return {"status": "ok", "count": count, "spreadsheet_id": spreadsheet_id, "worksheet": payload.worksheet}


@router.post("/upload-image")
async def upload_image(
    file: UploadFile = File(...),
    product_id: int | None = Form(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    allowed_types = {"image/jpeg", "image/png", "image/webp", "image/gif"}
    if file.content_type not in allowed_types:
        raise HTTPException(status_code=400, detail="Підтримуються JPG, PNG, WEBP або GIF")

    upload_dir = Path("app/static/uploads")
    upload_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(file.filename or "image.jpg").suffix.lower() or ".jpg"
    filename = f"{uuid4().hex}{suffix}"
    (upload_dir / filename).write_bytes(await file.read())
    url = f"/static/uploads/{filename}"
    if product_id is not None:
        product = db.query(Product).filter(Product.id == product_id).first()
        if not product:
            raise HTTPException(status_code=404, detail="Товар не знайдено")
        product.image_url = url
        db.commit()
    return {"status": "ok", "filename": file.filename, "url": url, "product_id": product_id}


@router.post("/analyze")
def analyze_product() -> dict[str, Any]:
    ai = LocalAIProvider()
    result = ai.analyze_product({"brand": "Example Brand", "sku": "SKU-001", "ean": "", "category": "Power tools"})
    return result


@router.post("/products/{product_id}/analyze")
def analyze_product_id(product_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    product = db.query(Product).filter(Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")

    ai = LocalAIProvider()
    product_data = {
        "sku": product.sku,
        "ean": product.ean,
        "brand": product.brand,
        "name": product.name,
        "description": product.description,
        "category": product.category,
    }
    result = ai.analyze_product(product_data)
    # persist suggestion
    suggestion = AiSuggestion(product_id=product_id, provider=ai.__class__.__name__, suggestion=result, confidence_overall=result.get("confidence"))
    db.add(suggestion)
    db.flush()

    # persist suggested attributes (if any)
    known = result.get("known_attributes") or {}
    if isinstance(known, dict):
        for name, val in known.items():
            # val can be plain value or dict with details
            if isinstance(val, dict):
                ai_value = val.get("value")
                confidence = val.get("confidence") or 0.0
                source_url = val.get("source") or None
            else:
                ai_value = val
                confidence = 0.0
                source_url = None

            attr = ProductAttribute(
                product_id=product_id,
                name=name,
                original_value=None,
                ai_value=str(ai_value) if ai_value is not None else None,
                approved_value=None,
                source_url=source_url,
                source_type=None,
                confidence=float(confidence),
                status="suggested",
            )
            db.add(attr)

    db.commit()
    return {"product_id": product_id, "ai": result}


@router.post("/products/{product_id}/attributes/{attr_id}/approve")
def approve_attribute(product_id: int, attr_id: int, payload: dict = Body(...), db: Session = Depends(get_db)) -> dict[str, Any]:
    approved_value = payload.get("approved_value")
    if approved_value is None:
        raise HTTPException(status_code=400, detail="approved_value is required")

    attr = db.query(ProductAttribute).filter(ProductAttribute.id == attr_id, ProductAttribute.product_id == product_id).first()
    if not attr:
        raise HTTPException(status_code=404, detail="Attribute not found")

    attr.approved_value = str(approved_value)
    attr.status = "approved"
    db.commit()
    return {"status": "ok", "attr_id": attr_id}


@router.post("/products/{product_id}/attributes/{attr_id}/reject")
def reject_attribute(product_id: int, attr_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    attr = db.query(ProductAttribute).filter(ProductAttribute.id == attr_id, ProductAttribute.product_id == product_id).first()
    if not attr:
        raise HTTPException(status_code=404, detail="Attribute not found")

    attr.status = "rejected"
    attr.approved_value = None
    db.commit()
    return {"status": "ok", "attr_id": attr_id}


@router.post("/products/{product_id}/approve")
def approve_product(product_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    product = db.query(Product).filter(Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    product.status = "APPROVED"
    db.commit()
    return {"status": "ok", "product_id": product_id}


@router.post("/export")
def export_approved(target: str = "excel", db: Session = Depends(get_db)) -> FileResponse:
    # Generic workbooks include the catalog; marketplace-specific output uses approved products only.
    payload = catalog_product_payload(db, approved_only=target == "rozetka")
    if not payload:
        message = "Немає підтверджених товарів для експорту" if target == "rozetka" else "Каталог порожній: спочатку імпортуйте товари"
        raise HTTPException(status_code=400, detail=message)

    if target in {"excel", "foks"}:
        exporter = FoksExporter()
    elif target == "rozetka":
        exporter = RozetkaExporter()
    else:
        raise HTTPException(status_code=400, detail="Невідомий формат експорту")
    path = exporter.export_products(payload)
    return FileResponse(
        path,
        filename=Path(path).name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@router.post("/process")
def run_processing(db: Session = Depends(get_db)) -> dict[str, Any]:
    return {"status": "not_implemented", "processed": 0}


@router.get("/products/{product_id}/search")
def product_search(product_id: int, q: str | None = None, db: Session = Depends(get_db)) -> dict[str, Any]:
    product = db.query(Product).filter(Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    query = q or " ".join(filter(None, [product.brand, product.name]))
    return {"query": query, "results": []}
