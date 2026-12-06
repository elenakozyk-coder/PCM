import json


def provider_schema(schema: dict) -> dict:
    """Keep native JSON grammar compatible; Pydantic still enforces all constraints."""
    unsupported = {"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "minItems", "maxItems", "pattern", "format", "default"}
    def visit(value):
        if isinstance(value, list):
            return [visit(item) for item in value]
        if not isinstance(value, dict):
            return value
        result = {}
        constraints = {}
        for key, item in value.items():
            if key in unsupported:
                if key != "default":
                    constraints[key] = item
            elif key in {"properties", "$defs"}:
                result[key] = {name: visit(definition) for name, definition in item.items()}
            else:
                result[key] = visit(item)
        if result.get("type") == "object":
            result["additionalProperties"] = False
        if constraints:
            result["description"] = (result.get("description", "") + " Constraints: " + json.dumps(constraints, ensure_ascii=False)).strip()
        return result
    return visit(schema)


def json_format(model) -> dict:
    return {"format": {"type": "json_schema", "schema": provider_schema(model.model_json_schema())}}
