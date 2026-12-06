"""Read-only catalog facets. Origin comes from the immutable creation audit."""
from sqlalchemy import case, func, select

from app.models.enterprise import AuditLog
from app.models.saas import Card

ORIGINS = {"prom", "rozetka", "shopify", "manual", "ai", "supplier", "unknown"}


def origin_expression():
    source = (select(AuditLog.source)
              .where(AuditLog.workspace_id == Card.workspace_id,
                     AuditLog.entity_type == "product", AuditLog.entity_id == Card.id,
                     AuditLog.action == "create")
              .order_by(AuditLog.created_at, AuditLog.id).limit(1)
              .correlate(Card).scalar_subquery())
    return case((source == "prom_import", "prom"),
                (source == "supplier_import", "supplier"),
                (source.in_(["ai_generation", "gemini", "openrouter", "anthropic"]), "ai"),
                (source == "api", "manual"), else_="unknown")


def catalog_summary(db, workspace_id):
    total, ready = db.execute(select(
        func.count(Card.id),
        func.coalesce(func.sum(case((Card.status.in_(["confirmed", "synced"]), 1), else_=0)), 0),
    ).where(Card.workspace_id == workspace_id)).one()
    categories = list(db.scalars(select(Card.category).where(
        Card.workspace_id == workspace_id, Card.category != "",
    ).distinct().order_by(Card.category).limit(500)))
    return {"total": total, "ready": ready, "draft": total - ready, "categories": categories}
