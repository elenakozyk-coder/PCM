from app.schemas.ai_product import GeneratedProduct
from app.schemas.saas import CardInput
from app.services.category_validation import CategoryValidator
from sqlalchemy.orm import Session


def to_pim_draft(
    product: GeneratedProduct,
    *,
    sku: str,
    image_urls: list[str] | None = None,
    db: Session | None = None,
    workspace_id: str | None = None,
) -> dict:
    """Map the vision response into the exact PCM CardInput create payload.

    SKU is caller-supplied. The mapped payload creates a draft and is never published.
    If db and workspace_id are provided, validates against category schema.
    """
    if not sku.strip():
        raise ValueError("SKU is required")

    base_payload = {
        "sku": sku.strip(),
        "title": product.title,
        "description": product.description,
        "category": product.category_suggestion,
        "attributes": product.attributes.model_dump(),
        "image_urls": image_urls or [],
        "notes": "AI-чернетка. Перевірте характеристики перед експортом.",
    }

    # Validate against category schema if possible
    if db and workspace_id and product.category_suggestion:
        validator = CategoryValidator(db, workspace_id)
        validation = validator.validate(product.category_suggestion, base_payload)
        if not validation["valid"]:
            # Add warnings but don't block - let user fix in editor
            warnings = [e["message"] for e in validation["errors"]]
            base_payload["notes"] = (
                "AI-чернетка. Перевірте характеристики перед експортом. "
                + " ".join(warnings[:3])
            )

        # Auto-fill marketplace flags based on schema
        schema = validator.get_schema_for_category(product.category_suggestion)
        if schema and schema.marketplace_map:
            marketplaces = {}
            for mp in schema.marketplace_map.keys():
                marketplaces[mp] = True
            base_payload["marketplaces"] = marketplaces

    payload = CardInput.model_validate(base_payload)
    return payload.model_dump(mode="json")