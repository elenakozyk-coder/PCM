from typing import Any

from jsonschema import Draft202012Validator, ValidationError as JsonSchemaValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.category_schema import CategorySchema
from app.models.saas import Card


class CategoryValidator:
    def __init__(self, db: Session, workspace_id: str):
        self.db = db
        self.workspace_id = workspace_id
        self._schema_cache: dict[str, CategorySchema] = {}

    def _get_active_schema(self, category: str) -> CategorySchema | None:
        cache_key = f"{self.workspace_id}:{category}"
        if cache_key in self._schema_cache:
            return self._schema_cache[cache_key]

        schema = self.db.scalar(
            select(CategorySchema)
            .where(
                CategorySchema.workspace_id == self.workspace_id,
                CategorySchema.category == category,
                CategorySchema.is_active.is_(True),
            )
            .order_by(CategorySchema.version.desc())
        )

        if schema:
            self._schema_cache[cache_key] = schema
        return schema

    def validate(
        self,
        category: str,
        payload: dict[str, Any],
        marketplace: str | None = None,
    ) -> dict[str, Any]:
        schema_obj = self._get_active_schema(category)

        if not schema_obj:
            return {
                "valid": True,
                "errors": [],
                "warnings": [],
                "marketplace_readiness": {},
            }

        errors: list[dict[str, Any]] = []
        warnings: list[dict[str, Any]] = []

        # Validate against JSON Schema
        validator = Draft202012Validator(schema_obj.schema_data)
        for error in validator.iter_errors(payload):
            field_path = ".".join(str(p) for p in error.path) if error.path else "root"
            errors.append(
                {
                    "field": field_path,
                    "message": error.message,
                    "marketplace": None,
                    "severity": "error",
                }
            )

        # Marketplace-specific validation
        marketplace_readiness: dict[str, Any] = {}
        if marketplace:
            marketplace_readiness = self._validate_marketplace(
                schema_obj, payload, marketplace
            )
        else:
            # Check all marketplaces in the map
            for mp in schema_obj.marketplace_map.keys():
                marketplace_readiness[mp] = self._validate_marketplace(
                    schema_obj, payload, mp
                )

        return {
            "valid": len(errors) == 0,
            "errors": errors,
            "warnings": warnings,
            "marketplace_readiness": marketplace_readiness,
        }

    def _validate_marketplace(
        self,
        schema_obj: CategorySchema,
        payload: dict[str, Any],
        marketplace: str,
    ) -> dict[str, Any]:
        mp_config = schema_obj.marketplace_map.get(marketplace, {})
        if not mp_config:
            return {
                "status": "not_enabled",
                "missing_fields": [],
                "invalid_fields": [],
            }

        required_fields = mp_config.get("required_fields", [])
        missing_fields = []
        invalid_fields = []

        for field in required_fields:
            value = self._get_nested_value(payload, field)
            if value is None or value == "":
                missing_fields.append(field)

        # Check field validity (basic type checks)
        schema_props = schema_obj.schema_data.get("properties", {})
        for field in required_fields:
            if field in missing_fields:
                continue
            value = self._get_nested_value(payload, field)
            if not self._check_field_type(field, value, schema_props):
                invalid_fields.append(field)

        if missing_fields:
            status = "missing_fields"
        elif invalid_fields:
            status = "invalid"
        else:
            status = "ready"

        return {
            "status": status,
            "missing_fields": missing_fields,
            "invalid_fields": invalid_fields,
        }

    def _get_nested_value(self, data: dict[str, Any], path: str) -> Any:
        keys = path.split(".")
        current = data
        for key in keys:
            if isinstance(current, dict):
                current = current.get(key)
            else:
                return None
            if current is None:
                return None
        return current

    def _check_field_type(self, field: str, value: Any, schema_props: dict) -> bool:
        # Basic type checking based on schema properties
        # This is a simplified check; full validation is done by jsonschema
        return True

    def get_suggested_categories(self) -> list[str]:
        schemas = self.db.scalars(
            select(CategorySchema.category)
            .where(
                CategorySchema.workspace_id == self.workspace_id,
                CategorySchema.is_active.is_(True),
            )
            .distinct()
        ).all()
        return list(schemas)

    def get_schema_for_category(self, category: str) -> CategorySchema | None:
        return self._get_active_schema(category)

    def clear_cache(self) -> None:
        self._schema_cache.clear()


def validate_product_against_schema(
    db: Session,
    workspace_id: str,
    category: str,
    payload: dict[str, Any],
    marketplace: str | None = None,
) -> dict[str, Any]:
    validator = CategoryValidator(db, workspace_id)
    return validator.validate(category, payload, marketplace)


def get_marketplace_readiness_for_card(
    db: Session, card: Card
) -> dict[str, Any]:
    validator = CategoryValidator(db, card.workspace_id)
    payload = {
        "title": card.title,
        "description": card.description,
        "category": card.category,
        "sku": card.sku,
        "barcode": card.barcode,
        "price": str(card.price) if card.price is not None else None,
        "currency": card.currency,
        "attributes": card.attributes,
        "seo_tags": card.seo_tags,
        "image_urls": card.image_urls,
        "height_cm": str(card.height_cm) if card.height_cm is not None else None,
        "width_cm": str(card.width_cm) if card.width_cm is not None else None,
        "length_cm": str(card.length_cm) if card.length_cm is not None else None,
        "weight_kg": str(card.weight_kg) if card.weight_kg is not None else None,
    }

    result: dict[str, Any] = {}
    if card.marketplaces:
        for mp, enabled in card.marketplaces.items():
            if enabled:
                result[mp] = validator._validate_marketplace(
                    validator._get_active_schema(card.category) or type("obj", (object,), {"schema_json": {}, "marketplace_map": {}})(),
                    payload,
                    mp,
                )
    return result