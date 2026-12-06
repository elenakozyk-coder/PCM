from __future__ import annotations
import logging
from typing import List, Dict, Any, Optional
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from sqlalchemy import select, func
from datetime import datetime, UTC

from app.models.inventory import ProductFamily, ProductVariant, StockBalance, StockLedger, ChangeType
from app.models.saas import Card, Workspace
from app.services.inventory import InventoryService, fingerprint
from app.services.security import fail

logger = logging.getLogger(__name__)

# --- DTOs ---

class ImportItemDTO(BaseModel):
    sku: str = Field(..., description="Артикул")
    name: str = Field(..., description="Назва")
    price: float = Field(..., gt=0)
    quantity: int = Field(default=0, ge=0)
    brand: Optional[str] = None
    barcode: Optional[str] = None

class ItemDiff(BaseModel):
    sku: str
    name: str
    old_price: Optional[float] = None
    new_price: float
    old_qty: Optional[int] = None
    new_qty: int
    action: str  # "CREATE", "UPDATE", "NO_CHANGE"

class ImportSessionDTO(BaseModel):
    session_id: str
    total_items: int
    diffs: List[ItemDiff] = []

class ImportResult(BaseModel):
    total_processed: int = 0
    created_new: int = 0
    updated_existing: int = 0
    errors: List[Dict[str, Any]] = []

# --- Engine ---

class BulkImportEngine:
    def __init__(self, db: Session, workspace: Workspace, user=None):
        self.db = db
        self.workspace = workspace
        self.user = user
        self.inventory = InventoryService(db, workspace, user)

    def analyze(self, warehouse_id: str, items: List[ImportItemDTO]) -> ImportSessionDTO:
        """Фаза 1: Аналіз та формування Diff"""
        # Перевіряємо склад
        self.inventory.owned(StockBalance.__table__.c.warehouse_id.table, warehouse_id) # Warehouse check
        
        session_id = f"imp_{fingerprint(items)[:12]}"
        diffs = []
        
        # Batch lookup for Cards by SKU
        skus = [item.sku for item in items]
        cards = {c.sku: c for c in self.db.scalars(
            select(Card).where(Card.workspace_id == self.workspace.id, Card.sku.in_(skus))
        )}

        for item in items:
            card = cards.get(item.sku)
            if card:
                # Шукаємо варіант та баланс
                variant = self.db.scalar(select(ProductVariant).where(ProductVariant.card_id == card.id))
                old_qty = 0
                if variant:
                    balance = self.db.scalar(select(StockBalance).where(
                        StockBalance.warehouse_id == warehouse_id, 
                        StockBalance.variant_id == variant.id
                    ))
                    old_qty = balance.available_quantity if balance else 0
                
                price_changed = float(card.price or 0) != item.price
                qty_changed = old_qty != item.quantity
                
                if price_changed or qty_changed:
                    diffs.append(ItemDiff(
                        sku=item.sku, name=item.name,
                        old_price=float(card.price) if card.price else None,
                        new_price=item.price,
                        old_qty=old_qty, new_qty=item.quantity,
                        action="UPDATE"
                    ))
            else:
                diffs.append(ItemDiff(
                    sku=item.sku, name=item.name,
                    new_price=item.price, new_qty=item.quantity,
                    action="CREATE"
                ))

        return ImportSessionDTO(session_id=session_id, total_items=len(items), diffs=diffs)

    def process(self, warehouse_id: str, items: List[ImportItemDTO], batch_size: int = 100) -> ImportResult:
        """Фаза 2: Реальний імпорт пачками"""
        result = ImportResult()
        for i in range(0, len(items), batch_size):
            batch = items[i : i + batch_size]
            try:
                self._process_batch(warehouse_id, batch, result)
                self.db.commit()
            except Exception as e:
                self.db.rollback()
                logger.error(f"Import batch error: {e}")
                result.errors.append({"index": i, "error": str(e)})
        return result

    def _process_batch(self, warehouse_id: str, batch: List[ImportItemDTO], result: ImportResult):
        skus = [item.sku for item in batch]
        existing_cards = {c.sku: c for c in self.db.scalars(
            select(Card).where(Card.workspace_id == self.workspace.id, Card.sku.in_(skus))
        )}

        for item in batch:
            result.total_processed += 1
            card = existing_cards.get(item.sku)
            
            if card:
                # UPDATE
                card.price = item.price
                variant = self.db.scalar(select(ProductVariant).where(ProductVariant.card_id == card.id))
                if not variant:
                    # Якщо картка була, а складського варіанту ні - створюємо
                    family = self.db.scalar(select(ProductFamily).where(ProductFamily.workspace_id == self.workspace.id).limit(1))
                    if not family:
                        family = ProductFamily(workspace_id=self.workspace.id, base_name="Імпортовані товари")
                        self.db.add(family)
                        self.db.flush()
                    variant = ProductVariant(workspace_id=self.workspace.id, family_id=family.id, card_id=card.id)
                    self.db.add(variant)
                    self.db.flush()
                
                balance = self.inventory.balance(warehouse_id, variant.id, create=True, require_active=False)
                diff = item.quantity - balance.available_quantity
                if diff != 0:
                    self.inventory.change(balance, diff, 0)
                    self.inventory.ledger(balance, ChangeType.IMPORT, f"bulk:{datetime.now(UTC).replace(tzinfo=None).timestamp()}", diff, 0)
                result.updated_existing += 1
            else:
                # CREATE
                # 1. Створюємо картку (Card)
                new_card = Card(
                    workspace_id=self.workspace.id,
                    sku=item.sku,
                    title=item.name,
                    price=item.price,
                    barcode=item.barcode or "",
                    status="confirmed"
                )
                self.db.add(new_card)
                self.db.flush()
                
                # 2. Сім'я та Варіант
                family = ProductFamily(workspace_id=self.workspace.id, base_name=item.name, brand=item.brand or "")
                self.db.add(family)
                self.db.flush()
                
                variant = ProductVariant(workspace_id=self.workspace.id, family_id=family.id, card_id=new_card.id)
                self.db.add(variant)
                self.db.flush()
                
                # 3. Баланс
                balance = self.inventory.balance(warehouse_id, variant.id, create=True, require_active=False)
                self.inventory.change(balance, item.quantity, 0)
                self.inventory.ledger(balance, ChangeType.IMPORT, f"bulk_new:{new_card.id}", item.quantity, 0)
                
                result.created_new += 1
