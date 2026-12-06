from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable

import httpx

from app.schemas.universal_product import UniversalProduct
from app.services.exporter.export_service import ExportError, ExportResult


DEFAULT_FIELDS = {
    "title": "name", "description": "description", "category": "category",
    "price": "price", "currency": "currency", "sku": "sku",
    "attributes": "attributes", "image_urls": "images",
}


def build_marketplace_payload(
    product: UniversalProduct, *, fields: dict[str, str] | None = None,
    transforms: dict[str, Callable[[Any], Any]] | None = None,
    defaults: dict[str, Any] | None = None, omit_nulls: bool = True,
) -> dict[str, Any]:
    """Map source fields into dotted destination paths; configuration stays server-side."""
    data = product.model_dump(mode="json")
    output: dict[str, Any] = {}
    mapping = DEFAULT_FIELDS if fields is None else fields
    for source, path in mapping.items():
        if source not in data or not path or any(not key for key in path.split(".")):
            raise ExportError("INVALID_MAPPING", "Invalid marketplace field mapping")
        value = data[source]
        if source in (transforms or {}):
            value = transforms[source](value)
        if omit_nulls and value is None:
            continue
        target = output
        keys = path.split(".")
        for key in keys[:-1]:
            if key in target and not isinstance(target[key], dict):
                raise ExportError("MAPPING_CONFLICT", "Conflicting marketplace paths")
            target = target.setdefault(key, {})
        if keys[-1] in target:
            raise ExportError("MAPPING_CONFLICT", "Duplicate marketplace destination path")
        target[keys[-1]] = value
    for key, value in (defaults or {}).items():
        if key in output:
            raise ExportError("MAPPING_CONFLICT", "Defaults overlap mapped product data")
        output[key] = value
    return output


@dataclass
class MarketplaceAdapter:
    """Endpoint/credentials are trusted deployment config, never request-body inputs."""
    name: str
    endpoint: str
    headers: dict[str, str] = field(default_factory=dict, repr=False)
    mapper: Callable[[UniversalProduct], dict[str, Any]] = build_marketplace_payload
    transport: httpx.AsyncBaseTransport | None = field(default=None, repr=False)

    async def export(self, product: UniversalProduct) -> ExportResult:
        url = httpx.URL(self.endpoint)
        if url.scheme != "https" or not url.host or url.userinfo:
            raise ExportError("INVALID_ENDPOINT", "Marketplace endpoint must use HTTPS")
        payload = self.mapper(product)
        try:
            # No redirects or automatic retries: POST may already have created a product.
            async with httpx.AsyncClient(timeout=30, follow_redirects=False, transport=self.transport) as client:
                response = await client.post(self.endpoint, headers=self.headers, json=payload)
            if not 200 <= response.status_code < 300:
                raise ExportError("MARKETPLACE_REJECTED", f"Marketplace returned HTTP {response.status_code}")
            return ExportResult(self.name, metadata={"status_code": response.status_code})
        except (httpx.TimeoutException, httpx.NetworkError) as exc:
            raise ExportError("DELIVERY_UNKNOWN", "Delivery could not be confirmed; check the destination before retrying") from exc


buildMarketplacePayload = build_marketplace_payload
