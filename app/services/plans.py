"""The server-owned subscription catalogue; prices are EUR per month."""
from app.config import settings

PLANS = {
    "START": {
        "price": 0,
        "sku_limit": 250,
        "users_limit": 3,
        "suppliers": 2,
        "managers": 1,
        "workers": 2,
        "ai_tickets_monthly": 50,
        "support": "Чат-підтримка",
        "popular": False,
    },
    "GROWTH": {
        "price": 3,
        "sku_limit": 5000,
        "users_limit": 6,
        "auto_sync": True,
        "margin_analytics": True,
        "suppliers": 5,
        "managers": 3,
        "workers": 5,
        "ai_tickets_monthly": 200,
        "support": "Чат-підтримка + пріоритет",
        "popular": True,
    },
    "SCALE": {
        "price": 5,
        "sku_limit": 2147483647,
        "sku_unlimited": True,
        "users_limit": 20,
        "priority_queue": True,
        "full_inventory_audit": True,
        "suppliers": 15,
        "managers": 10,
        "workers": 10,
        "ai_tickets_monthly": 500,
        "support": "Персональний менеджер",
        "popular": False,
    },
    # Legacy plan aliases for backward compatibility with tests
    "LITE": {
        "price": 19,
        "sku_limit": 5000,
        "suppliers": 3,
        "managers": 1,
        "workers": 2,
        "ai_tickets_monthly": 50,
        "support": "Чат-підтримка",
        "popular": False,
    },
    "STANDARD": {
        "price": 29,
        "sku_limit": 12000,
        "suppliers": 5,
        "managers": 3,
        "workers": 5,
        "ai_tickets_monthly": 200,
        "support": "Чат-підтримка + пріоритет",
        "popular": True,
    },
    "PRO": {
        "price": 49,
        "sku_limit": 30000,
        "suppliers": 15,
        "managers": 10,
        "workers": 10,
        "ai_tickets_monthly": 500,
        "support": "Персональний менеджер",
        "popular": False,
    },
}

ADDONS = {
    "TTN": {
        "price": 0,
        "label": "Генерація та реєстр ТТН (Нова Пошта / Укрпошта)",
        "description": "Автоматичне створення експрес-накладних, друк маркування та трекінг посилок",
        "features": ["Нова Пошта API", "Укрпошта API", "Meest API", "Масовий друк", "Трекінг-номери"],
        "status": "in_development",
        "badge": "У розробці",
        "enabled": False,
        "available": False,
    }
}

ROLE_MIGRATION = {
    "boss": "owner",
    "manager": "manager",
}

ROLES = ("owner", "admin", "manager", "content_editor", "packer", "worker", "viewer")


def normalize_role(role):
    return ROLE_MIGRATION.get(role, role)


def catalogue() -> dict:
    return {
        name: {
            **values,
            "ai_tickets_monthly": getattr(settings, "ai_tickets_" + name.lower(), values.get("ai_tickets_monthly", 0)),
            "currency": "EUR",
            "billing_interval": "month",
            "marketplaces": 10,
            "updates_per_hour": 1,
            "rozetka_parser": True,
            "basic_upload": True,
            "standard_import": "XML/XLS",
            "mcp_price": None,
        }
        for name, values in PLANS.items()
    }


def addons_catalogue() -> dict:
    return {
        name: {
            **values,
            "currency": "EUR",
            "billing_interval": "month",
        }
        for name, values in ADDONS.items()
    }
