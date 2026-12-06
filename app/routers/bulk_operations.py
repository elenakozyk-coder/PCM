from fastapi import APIRouter, Depends, UploadFile, File, Query
from sqlalchemy.orm import Session
import pandas as pd
import io
from typing import List
from datetime import datetime, UTC

from app.database.session import get_db
from app.models.saas import Workspace, Card, User
from app.models.inventory import ProductVariant, StockBalance, Warehouse
from app.services.importer.bulk_engine import BulkImportEngine, ImportItemDTO
from app.services.rbac import permitted_workspace
from app.services.security import current_user, fail
from fastapi.responses import StreamingResponse

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/import-export", tags=["Import & Export"])
manage_workspace = permitted_workspace("inventory:manage")
read_workspace = permitted_workspace("inventory:read")

@router.post("/analyze-excel")
async def analyze_excel(
    workspace_id: str,
    warehouse_id: str,
    file: UploadFile = File(...),
    workspace: Workspace = Depends(manage_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db)
):
    """Парсинг Excel та повернення Diff для рев'ю"""
    if not file.filename.endswith(('.xlsx', '.xls')):
        fail(400, "Тільки файли Excel (.xlsx, .xls) підтримуються")
    
    contents = await file.read()
    try:
        df = pd.read_excel(io.BytesIO(contents))
    except Exception as e:
        fail(400, f"Помилка читання Excel: {str(e)}")

    # Мапінг колонок (базовий, можна розширити)
    required_cols = {'sku', 'name', 'price', 'quantity'}
    if not required_cols.issubset({c.lower() for c in df.columns}):
        fail(400, f"Файл повинен містити колонки: {required_cols}")

    # Приводимо колонки до нижнього регістру для зручності
    df.columns = [c.lower() for c in df.columns]
    
    items = []
    for _, row in df.iterrows():
        try:
            items.append(ImportItemDTO(
                sku=str(row['sku']),
                name=str(row['name']),
                price=float(row['price']),
                quantity=int(row['quantity']),
                brand=str(row.get('brand', '')),
                barcode=str(row.get('barcode', ''))
            ))
        except Exception:
            continue # Пропускаємо биті рядки

    engine = BulkImportEngine(db, workspace, user)
    return engine.analyze(warehouse_id, items)

@router.post("/confirm-import")
async def confirm_import(
    workspace_id: str,
    warehouse_id: str,
    items: List[ImportItemDTO],
    workspace: Workspace = Depends(manage_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db)
):
    """Реальне виконання імпорту після підтвердження користувачем"""
    engine = BulkImportEngine(db, workspace, user)
    return engine.process(warehouse_id, items)

@router.get("/export-excel")
async def export_excel(
    workspace_id: str,
    warehouse_id: str | None = Query(None),
    workspace: Workspace = Depends(read_workspace),
    db: Session = Depends(get_db)
):
    """Експорт поточного складу в Excel"""
    from sqlalchemy import select
    
    # Отримуємо дані
    query = (
        select(Card.sku, Card.title, Card.price, StockBalance.available_quantity)
        .join(ProductVariant, ProductVariant.card_id == Card.id)
        .join(StockBalance, StockBalance.variant_id == ProductVariant.id)
        .where(Card.workspace_id == workspace.id)
    )
    
    if warehouse_id:
        query = query.where(StockBalance.warehouse_id == warehouse_id)

    data = db.execute(query).all()
    
    # Створюємо DataFrame
    df = pd.DataFrame(data, columns=['SKU', 'Назва', 'Ціна', 'Залишок'])
    
    # Записуємо в пам'ять
    output = io.BytesIO()
    with pd.ExcelWriter(output, engine='openpyxl') as writer:
        df.to_excel(writer, index=False, sheet_name='Склад')
    
    output.seek(0)
    
    filename = f"export_{workspace.id}_{datetime.now(UTC).replace(tzinfo=None).strftime('%Y%m%d_%H%M')}.xlsx"
    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )
