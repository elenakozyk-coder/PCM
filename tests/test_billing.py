"""Monobank financial boundary: real ECDSA signatures, simulated bank responses."""
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from uuid import uuid4
import base64
import json
import logging

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import func, select
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec

from app.config import settings
from app.models.billing import BillingContract, BillingReceipt, CheckoutOrder
from app.models.ai_economy import TicketWallet
from app.models.saas import Membership, Workspace
from app.services import billing, billing_worker, monobank_gateway as gateway
from app.services.production import validate_configuration
from test_saas import environment, register_user, product


def iso(value): return value.isoformat() + "Z"


class FakeBank:
    def __init__(self):
        self.invoices, self.subscriptions, self.payments = {}, {}, {}
        self.calls = []
        self.signer = ec.generate_private_key(ec.SECP256R1())

    def checkout(self, order, label):
        self.calls.append(order.id)
        identifier = ("sub_" if order.mode == "subscription" else "inv_") + order.id
        common = {"amount": order.amount_minor, "ccy": gateway.CURRENCIES[order.currency]}
        if order.mode == "subscription":
            self.subscriptions[identifier] = {**common, "subscriptionId": identifier, "interval": "1m", "status": "active", "startDate": iso(datetime.now(UTC).replace(tzinfo=None))}
            self.payments[identifier] = []
        else:
            self.invoices[identifier] = {**common, "invoiceId": identifier, "reference": order.id, "status": "created", "finalAmount": 0}
        return {"subscriptionId" if order.mode == "subscription" else "invoiceId": identifier, "pageUrl": "https://pay.mbnk.biz/" + identifier}

    def charge(self, identifier, *, at=None):
        value = self.subscriptions[identifier]
        self.payments[identifier].append({"amount": value["amount"], "ccy": value["ccy"], "status": "success", "chargedAt": iso(at or datetime.now(UTC).replace(tzinfo=None))})


@pytest.fixture
def payments(environment, monkeypatch):
    client, factory = environment
    identity = register_user(client, factory)
    wid = identity["workspaces"][0]["id"]
    for field, value in {"billing_enabled": True, "monobank_token": SecretStr("unit-merchant-token"), "monobank_test_mode": True,
        "monobank_recurring_enabled": True, "billing_currency": "uah", "billing_lite_minor": 100000,
        "billing_standard_minor": 150000, "billing_pro_minor": 200000, "billing_tickets_100_minor": 70000, "billing_manager_minor": 50000}.items():
        monkeypatch.setattr(settings, field, value)
    fake = FakeBank()
    monkeypatch.setattr(gateway, "merchant_id", lambda: "merchant-test")
    monkeypatch.setattr(gateway, "checkout", fake.checkout)
    monkeypatch.setattr(gateway, "invoice", lambda key: deepcopy(fake.invoices[key]))
    monkeypatch.setattr(gateway, "subscription", lambda key: deepcopy(fake.subscriptions[key]))
    monkeypatch.setattr(gateway, "payments", lambda key, date_from: deepcopy(fake.payments[key]))
    monkeypatch.setattr(gateway, "public_key", lambda force=False: fake.signer.public_key())
    factory.configure(autoflush=False)
    return client, factory, wid, fake


def checkout(client, wid, sku="plan_STANDARD", quantity=1, key=None):
    response = client.post(f"/api/v1/workspaces/{wid}/billing/checkout", json={"sku": sku, "quantity": quantity, "request_key": key or uuid4().hex})
    assert response.status_code == 201, response.text
    return response.json()


def event(client, fake, order_id, payload=None, *, bad=False, capability=None, kind="charge"):
    payload = payload or {"subscriptionId": "sub_" + order_id}
    body = json.dumps(payload).encode()
    signer = ec.generate_private_key(ec.SECP256R1()) if bad else fake.signer
    signature = base64.b64encode(signer.sign(body, ec.ECDSA(hashes.SHA256()))).decode()
    token = capability if capability is not None else gateway.callback_token(order_id)
    return client.post(f"/api/v1/billing/monobank/{order_id}/{token}/{kind}", content=body, headers={"X-Sign": signature, "Content-Type": "application/json"})


def activate(client, wid, fake):
    order = checkout(client, wid)
    fake.charge("sub_" + order["id"])
    response = event(client, fake, order["id"])
    assert response.status_code == 200, response.text
    return order


def test_checkout_never_grants_access_or_accepts_the_beta_plan_bypass(payments):
    client, factory, wid, fake = payments
    order = checkout(client, wid)
    assert order["amount_minor"] == 150000 and order["currency"] == "uah"
    scope = f"/api/v1/workspaces/{wid}"
    assert client.put(scope + "/subscription", json={"plan": "PRO"}).status_code == 402
    assert client.post(scope + "/products", json=product()).status_code == 402
    assert client.get(scope + "/products").status_code == 200
    assert client.get(scope + "/billing").json()["paid_access"] is False
    with factory() as db:
        assert db.get(Workspace, wid).plan == "LITE"
        assert db.scalar(select(func.count()).select_from(BillingReceipt)) == 0


@pytest.mark.parametrize("change", ["signature", "capability", "amount", "currency", "interval", "provider_id"])
def test_mismatched_or_untrusted_notifications_cannot_grant_entitlements(payments, change):
    client, factory, wid, fake = payments
    order = checkout(client, wid)
    identifier = "sub_" + order["id"]
    fake.charge(identifier)
    if change == "amount": fake.payments[identifier][0]["amount"] = 1
    if change == "currency": fake.payments[identifier][0]["ccy"] = 978
    if change == "interval": fake.subscriptions[identifier]["interval"] = "1y"
    response = event(client, fake, order["id"], {"subscriptionId": "other" if change == "provider_id" else identifier},
        bad=change == "signature", capability="x" * 64 if change == "capability" else None)
    assert response.status_code == (404 if change == "capability" else 400), response.text
    with factory() as db:
        assert db.get(Workspace, wid).plan == "LITE"
        assert db.scalar(select(func.count()).select_from(BillingReceipt)) == 0


def test_native_monthly_plan_and_duplicate_or_old_notifications(payments):
    client, factory, wid, fake = payments
    order = activate(client, wid, fake)
    identifier = "sub_" + order["id"]
    scope = f"/api/v1/workspaces/{wid}"
    assert client.get(scope + "/subscription").json()["plan"] == "STANDARD"
    assert client.post(scope + "/products", json=product()).status_code == 200
    assert client.put(scope + "/subscription", json={"plan": "PRO"}).status_code == 409
    # Same callback body does not hide a new payment; the bank history is authoritative.
    fake.charge(identifier, at=datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1))
    for _ in range(2): assert event(client, fake, order["id"]).status_code == 200
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(BillingReceipt)) == 2
        assert db.get(BillingContract, identifier).paid_until > datetime.now(UTC).replace(tzinfo=None) + timedelta(days=27)


def test_active_subscription_without_a_successful_charge_does_not_grant(payments):
    client, factory, wid, fake = payments
    order = checkout(client, wid)
    assert event(client, fake, order["id"]).status_code == 200
    assert client.get(f"/api/v1/workspaces/{wid}/billing").json()["paid_access"] is False


def test_ticket_credit_is_atomic_idempotent_and_survives_security_lockdown(payments):
    client, factory, wid, fake = payments
    activate(client, wid, fake)
    order = checkout(client, wid, "tickets_100")
    invoice = fake.invoices["inv_" + order["id"]]
    invoice.update(status="success", finalAmount=order["amount_minor"])
    with factory() as db:
        db.get(Workspace, wid).security_locked_at = datetime.now(UTC).replace(tzinfo=None); db.commit()
    for _ in range(3):
        response = event(client, fake, order["id"], {"invoiceId": invoice["invoiceId"]}, kind="invoice")
        assert response.status_code == 200, response.text
    with factory() as db:
        assert db.get(TicketWallet, wid).available == 100
        assert db.get(Workspace, wid).security_locked_at is not None


def test_concurrent_ticket_callbacks_cannot_double_credit(payments):
    client, factory, wid, fake = payments
    activate(client, wid, fake)
    order = checkout(client, wid, "tickets_100")
    fake.invoices["inv_" + order["id"]].update(status="success", finalAmount=order["amount_minor"])
    def settle(_):
        with factory() as db: billing.refresh_order(db, db.get(CheckoutOrder, order["id"]))
    with ThreadPoolExecutor(max_workers=2) as pool: list(pool.map(settle, range(2)))
    with factory() as db: assert db.get(TicketWallet, wid).available == 100


def test_seat_month_expires_without_deleting_existing_members(payments):
    client, factory, wid, fake = payments
    activate(client, wid, fake)
    order = checkout(client, wid, "seat_manager", quantity=2)
    assert order["amount_minor"] == 100000
    identifier = "sub_" + order["id"]
    fake.charge(identifier)
    assert event(client, fake, order["id"]).status_code == 200
    scope = f"/api/v1/workspaces/{wid}"
    assert client.get(scope + "/team").json()["limits"]["manager"] == 5
    with factory() as db:
        db.get(BillingContract, identifier).paid_until = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1); db.commit()
    assert client.get(scope + "/team").json()["limits"]["manager"] == 3


def test_expired_plan_preserves_data_and_blocks_writes(payments):
    client, factory, wid, fake = payments
    order = activate(client, wid, fake)
    scope = f"/api/v1/workspaces/{wid}"
    assert client.post(scope + "/products", json=product()).status_code == 200
    with factory() as db:
        db.get(BillingContract, "sub_" + order["id"]).paid_until = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1); db.commit()
    assert client.post(scope + "/products", json=product("new")).status_code == 402
    assert client.get(scope + "/products").status_code == 200


def test_ambiguous_creation_never_repeats_the_bank_post(payments, monkeypatch):
    client, factory, wid, fake = payments
    original = fake.checkout
    def timeout(order, label):
        original(order, label)
        raise gateway.MonobankError(502, "timeout", uncertain=True)
    monkeypatch.setattr(gateway, "checkout", timeout)
    key = uuid4().hex
    scope = f"/api/v1/workspaces/{wid}"
    assert client.post(scope + "/billing/checkout", json={"sku": "plan_STANDARD", "request_key": key}).status_code == 502
    with factory() as db:
        order = db.scalar(select(CheckoutOrder)); identifier = order.id
        assert order.status == "uncertain" and order.provider_id is None
    result = checkout(client, wid, key=key)
    assert result["status"] == "uncertain" and len(fake.calls) == 1
    assert client.post(scope + f"/billing/orders/{identifier}/retry").status_code == 200
    assert len(fake.calls) == 1
    fake.charge("sub_" + identifier)
    assert event(client, fake, identifier).status_code == 200
    assert client.get(scope + "/billing").json()["paid_access"]


def test_second_base_plan_and_payload_repricing_are_blocked(payments):
    client, factory, wid, fake = payments
    key = uuid4().hex
    first = checkout(client, wid, key=key)
    assert checkout(client, wid, key=key)["id"] == first["id"] and len(fake.calls) == 1
    scope = f"/api/v1/workspaces/{wid}"
    assert client.post(scope + "/billing/checkout", json={"sku": "plan_PRO", "request_key": uuid4().hex}).status_code == 409
    assert client.post(scope + "/billing/checkout", json={"sku": "plan_STANDARD", "request_key": key, "amount_minor": 1}).status_code == 422


def test_unpriced_addon_and_unactivated_recurring_service_are_disabled(payments, monkeypatch):
    client, factory, wid, fake = payments
    scope = f"/api/v1/workspaces/{wid}"
    monkeypatch.setattr(settings, "monobank_recurring_enabled", False)
    assert client.post(scope + "/billing/checkout", json={"sku": "plan_STANDARD", "request_key": uuid4().hex}).status_code == 409
    assert client.post(scope + "/billing/checkout", json={"sku": "tickets_500", "request_key": uuid4().hex}).status_code == 409
    assert not fake.calls


def test_billing_is_owner_and_workspace_scoped(payments):
    client, factory, wid, fake = payments
    order = activate(client, wid, fake)
    other = register_user(client, factory, "manager@example.com")
    with factory() as db:
        db.add(Membership(workspace_id=wid, user_id=other["user"]["id"], role="manager")); db.commit()
    scope = f"/api/v1/workspaces/{wid}"
    assert client.get(scope + "/billing").status_code == 403
    assert client.post(scope + "/billing/checkout", json={"sku": "tickets_100", "request_key": uuid4().hex}).status_code == 403
    assert client.post(f"/api/v1/workspaces/{other['workspaces'][0]['id']}/billing/orders/{order['id']}/refresh").status_code == 404


def test_cancellation_stops_renewal_without_removing_paid_access(payments, monkeypatch):
    client, factory, wid, fake = payments
    order = activate(client, wid, fake)
    identifier = "sub_" + order["id"]
    def cancel(key):
        fake.subscriptions[key]["status"] = "cancelled"
        return deepcopy(fake.subscriptions[key])
    monkeypatch.setattr(gateway, "cancel", cancel)
    response = client.post(f"/api/v1/workspaces/{wid}/billing/contracts/{identifier}/cancel")
    assert response.status_code == 200, response.text
    data = client.get(f"/api/v1/workspaces/{wid}/billing").json()
    assert data["paid_access"] and data["contracts"][0]["cancel_at_period_end"]
    assert client.post(f"/api/v1/workspaces/{wid}/billing/checkout", json={"sku": "plan_PRO", "request_key": uuid4().hex}).status_code == 409


def test_background_reconciliation_recovers_a_missed_callback(payments):
    client, factory, wid, fake = payments
    order = checkout(client, wid)
    fake.charge("sub_" + order["id"])
    with factory() as db:
        db.get(CheckoutOrder, order["id"]).next_check_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1); db.commit()
    billing_worker.sweep()
    assert client.get(f"/api/v1/workspaces/{wid}/billing").json()["paid_access"]


def test_no_currency_conversion_or_price_invention(monkeypatch):
    monkeypatch.setattr(settings, "billing_currency", "uah")
    for plan in ("lite", "standard", "pro"): monkeypatch.setattr(settings, "billing_" + plan + "_minor", None)
    assert all(row["unit_amount"] is None for row in billing.catalogue()[:3])
    monkeypatch.setattr(settings, "billing_currency", "eur")
    assert [row["unit_amount"] for row in billing.catalogue()[:3]] == [1900, 2900, 4900]


def test_production_rejects_free_beta_and_missing_merchant_token(monkeypatch):
    monkeypatch.setattr(settings, "environment", "production")
    monkeypatch.setattr(settings, "public_url", "https://pcm.example")
    monkeypatch.setattr(settings, "debug", False)
    monkeypatch.setattr(settings, "enable_legacy_api", False)
    monkeypatch.setattr(settings, "redis_url", SecretStr("redis://localhost/0"))
    monkeypatch.setattr(settings, "billing_enabled", False)
    with pytest.raises(RuntimeError, match="BILLING_ENABLED"): validate_configuration()
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "monobank_token", SecretStr(""))
    with pytest.raises(RuntimeError, match="MONOBANK_TOKEN"): validate_configuration()


def test_gateway_uses_documented_native_subscription_and_invoice_payloads(monkeypatch):
    captured = []
    monkeypatch.setattr(settings, "monobank_recurring_enabled", True)
    def capture(method, path, **kwargs):
        captured.append((method, path, kwargs)); return {"ok": True}
    monkeypatch.setattr(gateway, "request", capture)
    order = SimpleNamespace(id="a" * 32, sku="plan_LITE", workspace_id="b" * 32, amount_minor=100000, quantity=1, currency="uah", mode="subscription", return_base="https://pcm.example")
    gateway.checkout(order, "PCM LITE")
    method, path, kwargs = captured[-1]
    assert method == "POST" and path == "/api/merchant/subscription/create"
    assert kwargs["payload"]["interval"] == "1m" and kwargs["payload"]["ccy"] == 980
    assert kwargs["payload"]["amount"] == 100000
    assert gateway.callback_token(order.id) in kwargs["payload"]["webHookUrls"]["chargeUrl"]
    order.mode, order.sku = "payment", "tickets_100"
    gateway.checkout(order, "AI pack")
    assert captured[-1][1] == "/api/merchant/invoice/create"
    assert captured[-1][2]["payload"]["merchantPaymInfo"]["reference"] == order.id
    assert "saveCardData" not in captured[-1][2]["payload"]


def test_bank_transport_does_not_follow_redirects_or_retry_ambiguous_post(monkeypatch):
    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "monobank_token", SecretStr("test-token"))
    calls = []
    def handler(request):
        calls.append(request)
        assert request.headers["x-token"] == "test-token"
        raise httpx.ReadTimeout("simulated", request=request)
    original = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kwargs: original(transport=httpx.MockTransport(handler), **kwargs))
    with pytest.raises(gateway.MonobankError) as caught:
        gateway.request("POST", "/api/merchant/invoice/create", payload={"amount": 100})
    assert caught.value.uncertain and len(calls) == 1


def test_callback_capability_is_redacted_in_access_logs():
    from app.services.feed_access_logs import FeedAccessFilter
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, "%s %s %s %s %s", ("client", "POST", "/api/v1/billing/monobank/" + "a" * 32 + "/" + "secret" * 10 + "/charge", "1.1", 200), None)
    FeedAccessFilter().filter(record)
    assert "secret" not in record.getMessage() and "[REDACTED]" in record.getMessage()


def test_public_key_is_cached_and_a_new_key_can_verify_after_rotation(monkeypatch):
    from cryptography.hazmat.primitives import serialization
    import time
    monkeypatch.setattr(settings, "monobank_token", SecretStr("rotating-test-token"))
    identity = gateway.token_identity()
    gateway._public_keys.pop(identity, None)
    first = ec.generate_private_key(ec.SECP256R1())
    second = ec.generate_private_key(ec.SECP256R1())
    calls = []
    def get_key(method, path, **kwargs):
        calls.append(path)
        signer = first if len(calls) == 1 else second
        return {"key": base64.b64encode(signer.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)).decode()}
    monkeypatch.setattr(gateway, "request", get_key)
    body = b'{"invoiceId":"invoice-key-test"}'
    signature = base64.b64encode(first.sign(body, ec.ECDSA(hashes.SHA256()))).decode()
    assert gateway.verify(body, signature)["invoiceId"] == "invoice-key-test"
    gateway.verify(body, signature)
    assert len(calls) == 1
    gateway._public_keys[identity] = first.public_key(), time.monotonic() - 61
    signature = base64.b64encode(second.sign(body, ec.ECDSA(hashes.SHA256()))).decode()
    gateway.verify(body, signature)
    assert len(calls) == 2
    gateway._public_keys.pop(identity, None)


def test_final_amount_after_partial_refund_cannot_credit_a_full_pack(payments):
    client, factory, wid, fake = payments
    activate(client, wid, fake)
    order = checkout(client, wid, "tickets_100")
    invoice = fake.invoices["inv_" + order["id"]]
    invoice.update(status="success", finalAmount=1)
    assert event(client, fake, order["id"], {"invoiceId": invoice["invoiceId"]}, kind="invoice").status_code == 200
    with factory() as db: assert db.get(TicketWallet, wid) is None


def test_test_entitlements_and_a_different_merchant_cannot_leak_to_live(payments, monkeypatch):
    client, factory, wid, fake = payments
    order = activate(client, wid, fake)
    monkeypatch.setattr(settings, "monobank_test_mode", False)
    assert client.get(f"/api/v1/workspaces/{wid}/billing").json()["paid_access"] is False
    assert client.post(f"/api/v1/workspaces/{wid}/billing/orders/{order['id']}/refresh").status_code == 409
    monkeypatch.setattr(settings, "monobank_test_mode", True)
    monkeypatch.setattr(gateway, "merchant_id", lambda: "another-merchant")
    assert client.post(f"/api/v1/workspaces/{wid}/billing/orders/{order['id']}/refresh").status_code == 409


def test_abandoned_unpaid_checkout_can_be_replaced_but_paid_orders_cannot(payments, monkeypatch):
    client, factory, wid, fake = payments
    calls = []
    monkeypatch.setattr(gateway, "remove_unpaid", lambda identifier, mode: calls.append((identifier, mode)))
    order = checkout(client, wid)
    scope = f"/api/v1/workspaces/{wid}"
    response = client.post(scope + f"/billing/orders/{order['id']}/abandon")
    assert response.status_code == 200 and response.json()["status"] == "cancelled"
    assert calls == [("sub_" + order["id"], "subscription")]
    other = checkout(client, wid, "plan_PRO")
    fake.charge("sub_" + other["id"])
    assert event(client, fake, other["id"]).status_code == 200
    assert client.post(scope + f"/billing/orders/{other['id']}/abandon").status_code == 409


def test_paid_month_uses_bank_month_end_anchor_but_never_skips_an_unpaid_cycle():
    assert billing.paid_period_end(datetime(2026, 2, 28, 12), "2026-03-31T12:00:00Z") == datetime(2026, 3, 31, 12)
    assert billing.paid_period_end(datetime(2026, 1, 1, 12), "2026-03-01T12:00:00Z") == datetime(2026, 2, 1, 12)
