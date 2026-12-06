"""monobank acquiring: hosted checkout, native subscriptions and ECDSA webhooks.

Creation POSTs are deliberately never retried: the published API has no
documented idempotency key. Read requests may be retried by the caller.
"""
import base64
import hashlib
import json
import threading
import time
from urllib.parse import urlsplit

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from app.config import settings
from app.services.security import digest, fail

BASE = "https://api.monobank.ua"
CURRENCIES = {"uah": 980, "eur": 978}
_public_keys = {}
_merchants = {}
_cache_lock = threading.RLock()


class MonobankError(Exception):
    def __init__(self, status=502, message="Monobank тимчасово недоступний", *, uncertain=False):
        super().__init__(message)
        self.status, self.message, self.uncertain = status, message, uncertain


def ready():
    token = settings.monobank_token.get_secret_value()
    return bool(settings.billing_enabled and token and not any(c in token for c in "\r\n"))


def ensure_ready() -> None:
    """Перевіряє, чи увімкнено білінг та задано коректний токен Monobank."""
    if not ready():
        fail(503, "Monobank acquiring не налаштовано. Оплата недоступна")


class MonobankGateway:
    """Обгортка конфігурації платіжного шлюзу Monobank з явним fail-closed контролем."""

    def ready(self) -> bool:
        return ready()

    def ensure_ready(self) -> None:
        ensure_ready()


def request(method, path, *, payload=None, params=None):
    ensure_ready()
    try:
        with httpx.Client(timeout=httpx.Timeout(20, connect=5), follow_redirects=False) as client:
            response = client.request(method, BASE + path, json=payload, params=params,
                headers={"X-Token": settings.monobank_token.get_secret_value(), "X-Cms": "PCM", "X-Cms-Version": "1.0"})
    except httpx.TransportError:
        raise MonobankError(502, "Відповідь Monobank не отримано", uncertain=method == "POST") from None
    if response.status_code >= 400:
        code = response.status_code
        message = {403: "Monobank відхилив токен еквайрингу", 429: "Ліміт запитів Monobank. Спробуйте звірити статус пізніше"}.get(code, "Monobank відхилив запит")
        raise MonobankError(429 if code == 429 else 502, message, uncertain=method == "POST" and code not in {400, 403, 404, 405, 429})
    try:
        value = response.json() if response.content else {}
        if not isinstance(value, dict): raise ValueError()
        return value
    except (ValueError, TypeError):
        raise MonobankError(502, "Некоректна відповідь Monobank", uncertain=method == "POST") from None


def token_identity():
    return hashlib.sha256(settings.monobank_token.get_secret_value().encode()).hexdigest()


def merchant_id():
    key = token_identity()
    with _cache_lock:
        cached = _merchants.get(key)
        if cached and cached[1] > time.monotonic(): return cached[0]
        value = request("GET", "/api/merchant/details").get("merchantId")
        if not isinstance(value, str) or not 1 <= len(value) <= 100: raise MonobankError(message="Monobank не повернув ідентифікатор мерчанта")
        _merchants[key] = value, time.monotonic() + 300
        return value


def callback_token(order_id):
    return digest("monobank-webhook:" + order_id)


def checked_url(value):
    try:
        parsed = urlsplit(value or "")
        valid = parsed.scheme == "https" and parsed.hostname == "pay.mbnk.biz" and not parsed.username and not parsed.password and parsed.port in (None, 443)
    except (ValueError, TypeError, AttributeError): valid = False
    if not valid:
        raise MonobankError(message="Monobank повернув некоректне посилання оплати", uncertain=True)
    return value


def checkout(order, label):
    callback = order.return_base + f"/api/v1/billing/monobank/{order.id}/{callback_token(order.id)}"
    payload = {"amount": order.amount_minor, "ccy": CURRENCIES[order.currency], "validity": 3600,
        "redirectUrl": order.return_base + "/?checkout=" + order.id + "#billing"}
    if order.mode == "subscription":
        if not settings.monobank_recurring_enabled: fail(409, "Регулярні платежі Monobank ще не активовані")
        payload.update(interval="1m", webHookUrls={"chargeUrl": callback + "/charge", "statusUrl": callback + "/status"})
        return request("POST", "/api/merchant/subscription/create", payload=payload)
    payload.update(paymentType="debit", webHookUrl=callback + "/invoice", merchantPaymInfo={"reference": order.id, "destination": label,
        "basketOrder": [{"name": label, "qty": order.quantity, "sum": order.amount_minor // order.quantity,
            "total": order.amount_minor, "unit": "шт.", "code": order.sku}]})
    return request("POST", "/api/merchant/invoice/create", payload=payload)


def invoice(identifier):
    return request("GET", "/api/merchant/invoice/status", params={"invoiceId": identifier})


def subscription(identifier):
    return request("GET", "/api/merchant/subscription/status", params={"subscriptionId": identifier})


def payments(identifier, date_from):
    result = []
    for page in range(1, 11):
        value = request("GET", "/api/merchant/subscription/payments", params={"subscriptionId": identifier, "dateFrom": date_from, "limit": 100, "page": page})
        rows, pagination = value.get("payments"), value.get("pagination") or {}
        if not isinstance(rows, list) or not isinstance(pagination.get("totalPages"), int) or not 0 <= pagination["totalPages"] <= 10:
            raise MonobankError(message="Потрібна звірка історії платежів Monobank")
        result.extend(rows)
        if page >= pagination["totalPages"]: return result
    raise MonobankError(message="Історія платежів перевищує ліміт автоматичної звірки")


def remove_unpaid(identifier, mode):
    # Bank-side removal is permitted only before any successful payment.
    entity = "subscription" if mode == "subscription" else "invoice"
    return request("POST", f"/api/merchant/{entity}/remove", payload={entity + "Id": identifier})


def cancel(identifier):
    # refundAmount=0 stops future debits without refunding an already paid service period.
    current = subscription(identifier)
    if current.get("status") == "cancelled": return current
    try:
        request("POST", "/api/merchant/subscription/edit", payload={"subscriptionId": identifier, "action": "cancel", "refundAmount": 0})
    except MonobankError:
        if subscription(identifier).get("status") == "cancelled": return subscription(identifier)
        raise
    return subscription(identifier)


def public_key(force=False):
    identity = token_identity()
    with _cache_lock:
        cached = _public_keys.get(identity)
        if cached and (not force or time.monotonic() - cached[1] < 60): return cached[0]
        encoded = request("GET", "/api/merchant/pubkey").get("key", "")
        try:
            key = serialization.load_pem_public_key(base64.b64decode(encoded, validate=True))
            if not isinstance(key, ec.EllipticCurvePublicKey): raise ValueError()
        except (ValueError, TypeError):
            raise MonobankError(message="Некоректний відкритий ключ Monobank") from None
        _public_keys[identity] = key, time.monotonic()
        return key


def verify(body, signature):
    try:
        decoded = base64.b64decode(signature, validate=True)
        if not decoded or len(decoded) > 150: raise ValueError()
    except (ValueError, TypeError):
        fail(400, "Некоректний підпис Monobank")
    for force in (False, True):
        try:
            public_key(force=force).verify(decoded, body, ec.ECDSA(hashes.SHA256()))
            value = json.loads(body)
            if not isinstance(value, dict): raise ValueError()
            return value
        except InvalidSignature:
            continue
        except (ValueError, TypeError):
            fail(400, "Некоректне повідомлення Monobank")
    fail(400, "Некоректний підпис Monobank")
