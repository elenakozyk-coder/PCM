"""Fifty server-owned achievements; credits commit with the real action."""
from datetime import UTC, datetime
import hashlib

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.models.engagement import ActivityCounter, ActivityEvent, EarnedAchievement
from app.models.saas import uid

GROUPS = (
    ("products_created", "Створення товарів", (1, 10, 50, 100, 500), ("Перший товар", "Початок каталогу", "Автор каталогу", "Майстер асортименту", "Архітектор каталогу")),
    ("product_edits", "Редагування карток", (1, 10, 50, 100, 500), ("Перша правка", "Уважний редактор", "Редактор контенту", "Майстер деталей", "Експерт контенту")),
    ("products_reviewed", "Підтвердження карток", (1, 10, 50, 100, 500), ("Перша перевірка", "Контроль якості", "Надійний рев'юер", "Редактор якості", "Стандарт якості")),
    ("product_restores", "Відновлення з кошика", (1, 3, 5, 10, 25), ("Другий шанс", "Охоронець даних", "Дбайливий каталог", "Майстер відновлення", "Хранитель історії")),
    ("imported_products", "Імпортовані товари", (1, 25, 100, 500, 1000), ("Перший імпорт", "Партнер постачальника", "Імпорт без рутини", "Майстер імпорту", "Потужний асортимент")),
    ("generated_products", "AI-чернетки", (1, 5, 25, 100, 500), ("Перша AI-картка", "AI-помічник", "AI-редактор", "Майстер генерації", "AI-каталог")),
    ("exported_versions", "Унікальні версії в експорті", (1, 10, 100, 500, 1000), ("Перший експорт", "Надійний експортер", "Export Master", "Лідер експорту", "Експерт омніканалу")),
    ("export_channels", "Канали експорту", (1, 2, 3, 4, 5), ("Перший канал", "Два напрямки", "Три канали", "Широке покриття", "Омніканальний майстер")),
    ("export_batches", "Успішні операції експорту", (1, 5, 10, 25, 100), ("Перша доставка", "Регулярний експорт", "Ритм синхронізації", "Надійна доставка", "Майстер синхронізації")),
    ("active_days", "Дні активної роботи", (1, 3, 7, 14, 30), ("Перший робочий день", "Власний ритм", "Тиждень поступу", "Стабільна робота", "Місяць продуктивності")),
)
CATALOGUE = tuple({"id": f"{metric}_{target}", "metric": metric, "group": label, "target": target, "title": title,
                   "description": f"{label}: {target:,}."} for metric, label, targets, titles in GROUPS for target, title in zip(targets, titles))
BUSINESS_FIELDS = {"sku", "barcode", "title", "description", "category", "price", "currency", "attributes", "translations", "seo_tags", "marketplaces", "image_urls", "height_cm", "width_cm", "length_cm", "weight_kg", "notes"}


def insert_for(connection, model):
    return (sqlite_insert if connection.dialect.name == "sqlite" else pg_insert)(model)


def credit(connection, workspace_id, user_id, metric, key, *, active_day=True):
    now = datetime.now(UTC).replace(tzinfo=None)
    event_key = hashlib.sha256(str(key).encode()).hexdigest()
    statement = insert_for(connection, ActivityEvent).values(id=uid(), workspace_id=workspace_id, user_id=user_id, metric=metric, event_key=event_key, created_at=now)
    added = connection.execute(statement.on_conflict_do_nothing(index_elements=["workspace_id", "metric", "event_key"]).returning(ActivityEvent.id)).scalar_one_or_none()
    if not added:
        return False
    statement = insert_for(connection, ActivityCounter).values(id=uid(), workspace_id=workspace_id, user_id=user_id, metric=metric, value=1)
    count = connection.execute(statement.on_conflict_do_update(index_elements=["workspace_id", "user_id", "metric"], set_={"value": ActivityCounter.value + 1}).returning(ActivityCounter.value)).scalar_one()
    for achievement in CATALOGUE:
        if achievement["metric"] == metric and achievement["target"] <= count:
            statement = insert_for(connection, EarnedAchievement).values(id=uid(), workspace_id=workspace_id, user_id=user_id, achievement_id=achievement["id"], earned_at=now)
            connection.execute(statement.on_conflict_do_nothing(index_elements=["workspace_id", "user_id", "achievement_id"]))
    if active_day and metric != "active_days":
        credit(connection, workspace_id, user_id, "active_days", user_id + ":" + now.date().isoformat(), active_day=False)
    return True


def product_action(connection, user_id, card, before, after, action, changes, audit_id, source):
    workspace_id = card.workspace_id
    if action == "create":
        credit(connection, workspace_id, user_id, "products_created", audit_id)
    elif action == "restore":
        credit(connection, workspace_id, user_id, "product_restores", audit_id)
    elif action == "update" and BUSINESS_FIELDS.intersection(changes):
        credit(connection, workspace_id, user_id, "product_edits", audit_id)
    if before and after and before.get("status") == "draft" and after.get("status") == "confirmed":
        credit(connection, workspace_id, user_id, "products_reviewed", audit_id)
    if source == "supplier_import" and action in {"create", "update"}:
        credit(connection, workspace_id, user_id, "imported_products", audit_id)
    if source == "ai_generation" and action == "create":
        credit(connection, workspace_id, user_id, "generated_products", audit_id)


def export_credits(db, workspace, user, cards, destination, operation_id):
    if user.is_guest or not cards:
        return 0
    # One workspace/card/version/channel can be credited only once, even to a
    # different exporter. Retrying a download or an API receipt cannot farm rank.
    connection, count = db.connection(), 0
    for card in cards:
        if credit(connection, workspace.id, user.id, "exported_versions", f"{card['id']}:{card['version']}:{destination}"):
            count += 1
    if count:
        credit(connection, workspace.id, user.id, "export_channels", user.id + ":" + destination)
        credit(connection, workspace.id, user.id, "export_batches", str(operation_id) + ":" + destination)
    return count
