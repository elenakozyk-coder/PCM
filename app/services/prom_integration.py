"""Prom's public JSON API edits existing products; it has no product-create route."""
import asyncio
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from email.utils import parsedate_to_datetime
import json
import math
import re
import time
from urllib.parse import quote

import httpx
from app.services.integration_policy import MAX_AUTOMATIC_WAIT, TRANSIENT_HTTP

BASE_URL = "https://my.prom.ua/api/v1"
REQUEST_TIMEOUT = 20.0
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


class PromError(Exception):
    def __init__(self, message: str, *, status: str = "error", http_status: int | None = None, retry_after: int | None = None, retryable: bool = False):
        self.message, self.status, self.http_status, self.retry_after = message, status, http_status, retry_after
        self.retryable = retryable


def safe_message(value, token: str) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    for secret in (json.dumps(token, ensure_ascii=False)[1:-1], token, quote(token, safe="")):
        if secret:
            text = text.replace(secret, "[REDACTED]")
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]", "", text).strip()
    return text[:16000] or "Prom повернув помилку без пояснення"


def build_marketplace_payload(product: dict, prom_product_id: str) -> dict:
    """Send only documented writable fields. SKU identifies; images stay remote."""
    try:
        price = Decimal(str(product.get("price")))
        if not price.is_finite() or price <= 0:
            raise ValueError()
    except (InvalidOperation, ValueError, TypeError):
        raise PromError("Prom: вкажіть додатну ціну товару") from None
    if not str(product.get("title", "")).strip():
        raise PromError("Prom: назва товару порожня")
    return {"id": int(prom_product_id), "name": product["title"], "description": product.get("description", ""), "price": float(price)}


def retry_seconds(value: str | None) -> int | None:
    if not value:
        return None
    try:
        return max(0, min(MAX_AUTOMATIC_WAIT + 1, int(value)))
    except (ValueError, OverflowError):
        try:
            expiry = parsedate_to_datetime(value)
            if expiry.tzinfo is None:
                expiry = expiry.replace(tzinfo=timezone.utc)
            return max(0, min(MAX_AUTOMATIC_WAIT + 1, math.ceil((expiry - datetime.now(timezone.utc)).total_seconds())))
        except (ValueError, TypeError, OverflowError):
            return None


class PromIntegration:
    def __init__(self, token: str):
        self.token = token
        self.headers = {"Authorization": "Bearer " + token, "X-LANGUAGE": "uk", "Accept": "application/json"}
        self.deadline = 0.0

    async def request(self, client: httpx.AsyncClient, method: str, path: str, **kwargs) -> dict:
        remaining = min(REQUEST_TIMEOUT, self.deadline - time.monotonic()) if self.deadline else REQUEST_TIMEOUT
        if remaining <= 0:
            raise PromError("Час синхронізації вичерпано. Цей товар не надсилався")
        try:
            # httpx read timeout is per chunk; this bound covers the entire response.
            async with asyncio.timeout(remaining):
                async with client.stream(method, BASE_URL + path, headers=self.headers,
                    timeout=httpx.Timeout(remaining, connect=min(5, remaining)), **kwargs) as response:
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        if len(body) + len(chunk) > MAX_RESPONSE_BYTES:
                            raise PromError("Prom повернув надто велику відповідь", status="unknown" if method == "POST" else "error")
                        body.extend(chunk)
        except (httpx.RequestError, TimeoutError):
            raise PromError("Результат доставки невідомий. Перевірте товар у Prom перед повторним надсиланням" if method == "POST" else "Не вдалося отримати товар із Prom",
                            status="unknown" if method == "POST" else "error", retryable=method == "GET") from None
        try:
            data = json.loads(body)
        except ValueError:
            data = None
        if not 200 <= response.status_code < 300:
            detail = (data.get("error") or data.get("message") or data.get("errors")) if isinstance(data, dict) else None
            defaults = {401: "Prom: API-токен недійсний", 403: "Prom: токен не має необхідних прав", 404: "Товар не знайдено в Prom. Вкажіть ID існуючого товару або перевірте external_id", 429: "Prom: перевищено ліміт запитів"}
            raise PromError(safe_message(detail, self.token) if detail else defaults.get(response.status_code, f"Prom: HTTP {response.status_code}"),
                status="unknown" if method == "POST" and (response.status_code >= 500 or response.is_redirect) else "error",
                http_status=response.status_code, retry_after=retry_seconds(response.headers.get("retry-after")),
                retryable=method == "GET" and response.status_code in TRANSIENT_HTTP)
        if not isinstance(data, dict):
            raise PromError("Prom повернув некоректну відповідь", status="unknown" if method == "POST" else "error", http_status=response.status_code)
        return data

    async def check_connection(self):
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False) as client:
            data = await self.request(client, "GET", "/products/list", params={"limit": 1})
        if not isinstance(data.get("products"), list):
            raise PromError("Prom не підтвердив доступ до списку товарів")

    async def product_page(self, last_id: str | None = None):
        params = {"limit": 100}
        if last_id:
            params["last_id"] = int(last_id)
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False) as client:
            data = await self.request(client, "GET", "/products/list", params=params)
        products = data.get("products")
        if not isinstance(products, list) or len(products) > 100:
            raise PromError("Prom повернув некоректну сторінку каталогу")
        if any(not isinstance(item, dict) or isinstance(item.get("id"), bool) or not isinstance(item.get("id"), int) or not 1 <= item["id"] <= 9223372036854775807 for item in products):
            raise PromError("Prom повернув некоректний ID товару")
        if len({item["id"] for item in products}) != len(products):
            raise PromError("Prom повернув дублікати ID на одній сторінці")
        return {"products": products}

    async def push_products(self, products: list[dict], prom_ids: dict[str, str], *, before_product=None):
        self.deadline = time.monotonic() + 120
        stopped: PromError | None = None
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False) as client:
            for product in products:
                result = {"card_id": product["id"], "sku": product["sku"], "prom_product_id": None,
                          "http_status": None, "retry_after": None}
                try:
                    if stopped:
                        raise stopped
                    if before_product:
                        before_product()
                    # Validate before the first request, including null/zero prices.
                    build_marketplace_payload(product, "1")
                    identifier = prom_ids.get(product["id"]) or product.get("prom_product_id") or product.get("attributes", {}).get("prom_product_id")
                    if identifier and (not str(identifier).isascii() or not str(identifier).isdecimal() or not 1 <= int(identifier) <= 9223372036854775807):
                        raise PromError("Некоректний ID Prom у картці товару")
                    path = "/products/" + str(identifier) if identifier else "/products/by_external_id/" + quote(product["sku"], safe="")
                    remote = (await self.request(client, "GET", path)).get("product")
                    remote_id = remote.get("id") if isinstance(remote, dict) else None
                    if isinstance(remote_id, bool) or not isinstance(remote_id, int) or not 1 <= remote_id <= 9223372036854775807:
                        raise PromError("Prom не повернув коректний ID існуючого товару")
                    result["prom_product_id"] = str(remote_id)
                    if str(remote.get("sku", "")) != product["sku"]:
                        raise PromError("Артикул у Prom не збігається з SKU картки. Перевірте зіставлення; API не змінює артикул")
                    if remote.get("currency") != product["currency"]:
                        raise PromError("Валюта у Prom не збігається з валютою картки. API не змінює валюту")
                    payload = build_marketplace_payload(product, str(remote_id))
                    if before_product:
                        before_product()
                    data = await self.request(client, "POST", "/products/edit", json=[payload])
                    errors, processed = data.get("errors", {}), data.get("processed_ids", [])
                    if not isinstance(errors, dict) or not isinstance(processed, list):
                        raise PromError("Prom не підтвердив результат оновлення", status="unknown")
                    if str(remote_id) in errors:
                        raise PromError(safe_message(errors[str(remote_id)], self.token))
                    if any(isinstance(item, bool) or not isinstance(item, int) for item in processed) or remote_id not in processed:
                        raise PromError("Prom не підтвердив оновлення цього товару", status="unknown")
                    result.update(status="success", message="Назву, опис і ціну оновлено через Prom API")
                except PromError as exc:
                    result.update(status=exc.status, message=exc.message, http_status=exc.http_status, retry_after=exc.retry_after)
                    if stopped is None and (exc.http_status in {401, 403, 423} | TRANSIENT_HTTP or exc.retryable or exc.status == "unknown"):
                        # Fail fast for the rest of this operation, including uncertain writes.
                        stopped = PromError("Цей товар не надсилався: " + exc.message,
                                            http_status=exc.http_status, retry_after=exc.retry_after)
                yield result
