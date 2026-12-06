from app.models.product import Product, ProductAttribute, ProductSource, Job
from app.models.ai_suggestion import AiSuggestion
from app.models.activity_log import ActivityLog
from app.models.category_schema import CategorySchema
import app.models.saas  # noqa: F401
import app.models.supplier_import  # noqa: F401
import app.models.enterprise  # noqa: F401
import app.models.engagement  # noqa: F401
import app.models.ai_economy  # noqa: F401
import app.models.omnichannel  # noqa: F401
import app.models.billing  # noqa: F401
import app.models.inventory  # noqa: F401
import app.models.orders  # noqa: F401 — Order, OrderLine, ExternalOrderLink, OutboxEvent
import app.models.beta  # noqa: F401
import app.models.stock_sync  # noqa: F401
import app.services.product_lifecycle  # noqa: F401 — register audit/visibility hooks for every Session
import app.services.inventory_lifecycle  # noqa: F401

__all__ = [
    "Product",
    "ProductAttribute",
    "ProductSource",
    "Job",
    "AiSuggestion",
    "ActivityLog",
    "CategorySchema",
]
