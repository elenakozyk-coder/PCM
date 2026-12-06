"""Server-owned Monobank prices, atomic receipts and expiring entitlements."""
import calendar
from datetime import UTC, datetime, timedelta, timezone
import hashlib

from sqlalchemy import select
from app.config import settings
from app.models.billing import BillingContract, BillingEvent, BillingReceipt, CheckoutOrder, WorkspaceAddon
from app.models.saas import Workspace, SyncLog
from app.services import monobank_gateway as gateway
from app.services.plans import PLANS, ADDONS
from app.services.product_lifecycle import record_audit
from app.services.saas_core import lock_workspace
from app.services.security import fail, require_account, require_owner
from app.services.team import ensure_plan_seats
from app.services.subscriptions import ensure_workspace_subscription


def catalogue():
    currency = settings.billing_currency
    result = []
    # Keep legacy checkout identifiers/order stable; /billing/plans exposes modern tiers.
    for name in ("LITE", "STANDARD", "PRO", "START", "GROWTH", "SCALE"):
        plan = PLANS[name]
        amount = getattr(settings, f"billing_{name.lower()}_minor", None)
        if amount is None and currency == "eur": amount = plan["price"] * 100
        result.append({"sku": "plan_" + name, "label": "PCM " + name, "unit_amount": amount,
            "interval": "month", "currency": currency,
            "price_eur": plan["price"], "users_limit": plan.get("users_limit", 1 + plan["managers"] + plan["workers"]),
            "sku_unlimited": bool(plan.get("sku_unlimited", False)),
            "details": f"{plan['sku_limit']:,} SKU · {plan['ai_tickets_monthly']} AI-квитків/міс."})
    # Addons
    for addon_name, addon in ADDONS.items():
        amount = getattr(settings, f"billing_{addon_name.lower()}_minor", None)
        if amount is None and currency == "eur": amount = addon["price"] * 100
        result.append({"sku": f"addon_{addon_name}", "label": addon["label"], "unit_amount": amount,
            "interval": "month", "currency": currency,
            "details": addon["description"]})
    for quantity in (100, 500, 1000):
        result.append({"sku": f"tickets_{quantity}", "label": f"{quantity} AI-квитків", "unit_amount": getattr(settings, f"billing_tickets_{quantity}_minor"), "interval": None, "currency": currency})
    for role in ("manager", "packer"):
        field = "worker" if role == "packer" else role
        result.append({"sku": "seat_" + role, "label": "Додаткове місце " + role, "unit_amount": getattr(settings, f"billing_{field}_minor", None), "interval": "month", "currency": currency})
    return result


def workspace_addons(db, workspace_id):
    saved = {row.code: row.enabled for row in db.scalars(select(WorkspaceAddon).where(WorkspaceAddon.workspace_id == workspace_id))}
    paid = {row.sku.removeprefix("addon_").lower() for row in live_contracts(db, workspace_id) if row.sku.startswith("addon_") and row.status == "active"}
    return [{"id": code.lower(), "code": code.lower(), "name": item["label"],
             "description": item["description"], "price_eur": item["price"], "currency": "EUR",
             "label": item["label"], "features": item["features"],
             "status": item.get("status", "available"),
             "badge": item.get("badge", ""),
             "available": item.get("available", True),
             "enabled": False if not item.get("available", True) else bool(saved.get(code.lower(), code.lower() in paid))}
            for code, item in ADDONS.items()]


def subscription_summary(db, workspace):
    from app.services.subscriptions import ensure_workspace_subscription
    row = ensure_workspace_subscription(db, workspace.id)
    plan = workspace.plan if workspace.plan in PLANS else "START"
    price = PLANS[plan]["price"]
    if (row.plan, row.price_eur) != (plan, price):
        row.plan, row.price_eur = plan, price
        db.commit()
    addons = workspace_addons(db, workspace.id)
    from app.services.team import seat_usage
    active_seats, pending_seats = seat_usage(db, workspace.id)
    total = price + sum(item["price_eur"] for item in addons if item["enabled"])
    return {"workspace_id": workspace.id, "plan": plan, "price_eur": price,
            "active_seats": active_seats, "pending_seats": pending_seats,
            "extra_seats": {role: (workspace.extra_manager_seats or 0) if role in {"admin", "manager", "content_editor"} else (workspace.extra_worker_seats or 0) if role in {"packer", "viewer"} else 0 for role in active_seats},
            "status": row.status, "billing_cycle": row.billing_cycle, "currency": "EUR",
            "monthly_total_eur": total, "monthly_price": total, "addons": addons,
            "sku_limit": PLANS[plan]["sku_limit"], "sku_unlimited": bool(PLANS[plan].get("sku_unlimited")),
            "users_limit": PLANS[plan].get("users_limit", 1 + PLANS[plan]["managers"] + PLANS[plan]["workers"]),
            "created_at": row.created_at.isoformat() + "Z"}


def toggle_workspace_addon(db, workspace, code, enabled=None):
    from app.services.subscriptions import ensure_workspace_subscription
    code = code.lower()
    if code.upper() not in ADDONS:
        fail(404, "Аддон не знайдено")
    if not ADDONS[code.upper()].get("available", True):
        fail(409, "Цей модуль зараз у розробці")
    ensure_workspace_subscription(db, workspace.id)
    lock_workspace(db, workspace)
    row = db.get(WorkspaceAddon, (workspace.id, code))
    current = next(item["enabled"] for item in workspace_addons(db, workspace.id) if item["id"] == code)
    if row is None:
        row = WorkspaceAddon(workspace_id=workspace.id, code=code)
        db.add(row)
    row.enabled = not current if enabled is None else enabled
    db.commit()
    result = subscription_summary(db, workspace)
    addon = next(item for item in result["addons"] if item["id"] == code)
    return {**addon, "addon": addon, "monthly_total_eur": result["monthly_total_eur"], "subscription": result}


def live_contracts(db, workspace_id):
    return list(db.scalars(select(BillingContract).where(BillingContract.workspace_id == workspace_id,
        BillingContract.test_mode == settings.monobank_test_mode, BillingContract.paid_until > datetime.now(UTC).replace(tzinfo=None))))


def has_paid_access(db, workspace_id):
    return not settings.billing_enabled or any(row.sku.startswith("plan_") for row in live_contracts(db, workspace_id))


def reconcile(db, workspace):
    """The caller holds the workspace mutex. Expiry preserves products and team history."""
    if not settings.billing_enabled: return
    contracts = live_contracts(db, workspace.id)
    plans = [row for row in contracts if row.sku.startswith("plan_")]
    if plans: workspace.plan = max(plans, key=lambda row: row.paid_until).sku.removeprefix("plan_")
    workspace.extra_manager_seats = sum(row.quantity for row in contracts if row.sku == "seat_manager")
    workspace.extra_worker_seats = sum(row.quantity for row in contracts if row.sku in {"seat_packer", "seat_worker"})
    # Sync addons
    workspace.mcp_enabled = False
    db.flush()


def order_data(order):
    return {"id": order.id, "sku": order.sku, "quantity": order.quantity, "status": order.status,
        "amount_minor": order.amount_minor, "currency": order.currency,
        "checkout_url": order.checkout_url if order.status == "open" and order.expires_at > datetime.now(UTC).replace(tzinfo=None) else None,
        "created_at": order.created_at.isoformat() + "Z", "expires_at": order.expires_at.isoformat() + "Z", "message": order.last_error}


def overview(db, workspace):
    subscription = subscription_summary(db, workspace)
    contracts = db.scalars(select(BillingContract).where(BillingContract.workspace_id == workspace.id,
        BillingContract.test_mode == settings.monobank_test_mode).order_by(BillingContract.updated_at.desc()))
    orders = db.scalars(select(CheckoutOrder).where(CheckoutOrder.workspace_id == workspace.id,
        CheckoutOrder.test_mode == settings.monobank_test_mode).order_by(CheckoutOrder.created_at.desc()).limit(30))
    receipts = db.scalars(select(BillingReceipt).join(CheckoutOrder, BillingReceipt.order_id == CheckoutOrder.id).where(
        BillingReceipt.workspace_id == workspace.id, CheckoutOrder.test_mode == settings.monobank_test_mode).order_by(BillingReceipt.created_at.desc()).limit(30))
    return {"subscription": subscription, "monthly_total_eur": subscription["monthly_total_eur"], "addons": subscription["addons"],
        "enabled": settings.billing_enabled, "ready": gateway.ready(), "test_mode": settings.monobank_test_mode,
        "recurring_enabled": settings.monobank_recurring_enabled, "paid_access": has_paid_access(db, workspace.id),
        "catalogue": catalogue(), "orders": [order_data(row) for row in orders],
        "contracts": [{"id": row.id, "sku": row.sku, "quantity": row.quantity, "status": row.status,
            "cancel_at_period_end": row.cancel_at_period_end, "paid_until": row.paid_until.isoformat() + "Z" if row.paid_until else None} for row in contracts],
        "receipts": [{"id": row.id, "amount_minor": row.amount_minor, "currency": row.currency,
            "created_at": row.created_at.isoformat() + "Z"} for row in receipts]}


def create_checkout(db, workspace, user, payload):
    require_account(user); require_owner(db, workspace, user)
    if not user.onboarded: fail(403, "Спочатку ознайомтеся з бібліотекою знань")
    if not gateway.ready(): fail(503, "Monobank acquiring не налаштовано. Оплата недоступна")
    merchant = gateway.merchant_id()
    lock_workspace(db, workspace)
    require_owner(db, workspace, user)
    previous = db.scalar(select(CheckoutOrder).where(CheckoutOrder.workspace_id == workspace.id, CheckoutOrder.request_key == payload.request_key))
    if previous:
        if (previous.sku, previous.quantity, previous.test_mode) != (payload.sku, payload.quantity, settings.monobank_test_mode):
            fail(409, "Ключ оплати вже використано для іншого замовлення")
        db.commit()
        return order_data(previous)
    item = next((row for row in catalogue() if row["sku"] == payload.sku), None)
    if item is None: fail(422, "Невідомий тариф або доповнення")
    if not item["unit_amount"]: fail(409, "Ціну в обраній валюті ще не налаштовано")
    if item["interval"] and not settings.monobank_recurring_enabled: fail(409, "Регулярні платежі Monobank ще не активовані")
    is_plan = payload.sku.startswith("plan_")
    is_addon = payload.sku.startswith("addon_")
    pending = db.scalar(select(CheckoutOrder).where(CheckoutOrder.workspace_id == workspace.id,
        CheckoutOrder.test_mode == settings.monobank_test_mode, CheckoutOrder.status.in_(["dispatching", "uncertain", "open"]),
        CheckoutOrder.sku.like("plan_%") if is_plan else (CheckoutOrder.sku.like("addon_%") if is_addon else CheckoutOrder.sku == payload.sku)))
    if pending: fail(409, "Є незавершене замовлення. Продовжіть оплату або звірте статус в історії")
    if is_plan:
        if db.scalar(select(BillingContract.id).where(BillingContract.workspace_id == workspace.id,
            BillingContract.test_mode == settings.monobank_test_mode, BillingContract.sku.like("plan_%"),
            BillingContract.status.notin_(["cancelled", "expired"]))):
            fail(409, "Спочатку завершіть чинну підписку. Паралельне щомісячне списання заблоковано")
        if any(row.sku.startswith("plan_") for row in live_contracts(db, workspace.id)):
            fail(409, "Новий тариф можна обрати після кінця поточного оплаченого періоду")
        target = payload.sku.removeprefix("plan_")
        if workspace.product_count > PLANS[target]["sku_limit"]: fail(409, "Кількість SKU перевищує ліміт тарифу")
        ensure_plan_seats(db, workspace, target)
    elif is_addon:
        if not has_paid_access(db, workspace.id): fail(402, "Спочатку оплатіть основний тариф")
        addon_name = payload.sku.removeprefix("addon_")
        if addon_name not in ADDONS: fail(409, "Невідомий аддон")
    elif not has_paid_access(db, workspace.id): fail(402, "Спочатку оплатіть основний тариф")
    order = CheckoutOrder(workspace_id=workspace.id, user_id=user.id, request_key=payload.request_key,
        sku=payload.sku, quantity=payload.quantity, amount_minor=item["unit_amount"] * payload.quantity, currency=item["currency"],
        mode="subscription" if item["interval"] else "payment", test_mode=settings.monobank_test_mode,
        status="dispatching", merchant_id=merchant, customer_email=user.email, return_base=settings.public_url.rstrip("/"),
        expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=1), next_check_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=30))
    db.add(order); db.flush()
    if payload.sku.startswith("tickets_"):
        from app.services.tickets import order_pack
        order.ticket_request_id = order_pack(db, workspace, user, int(payload.sku.removeprefix("tickets_")), order.id).id
    record_audit(db, workspace.id, "billing", order.id, "checkout_requested", {"sku": order.sku, "amount_minor": order.amount_minor, "currency": order.currency})
    identifier = order.id
    db.commit()
    try:
        remote = gateway.checkout(order, item["label"])
        provider_id = remote.get("subscriptionId" if order.mode == "subscription" else "invoiceId")
        url = gateway.checked_url(remote.get("pageUrl"))
        if not isinstance(provider_id, str) or not 1 <= len(provider_id) <= 180:
            raise gateway.MonobankError(message="Monobank не повернув ідентифікатор оплати", uncertain=True)
    except gateway.MonobankError as error:
        lock_workspace(db, workspace, allow_locked=True)
        order = db.get(CheckoutOrder, identifier); db.refresh(order)
        if order.status == "dispatching": order.status = "uncertain" if error.uncertain else "failed"
        order.last_error = ("Відповідь банку втрачено. Нове створення заблоковано; потрібна звірка з Monobank" if error.uncertain else error.message)
        db.commit()
        fail(error.status, order.last_error)
    lock_workspace(db, workspace, allow_locked=True)
    order = db.get(CheckoutOrder, identifier); db.refresh(order)
    if order.provider_id and order.provider_id != provider_id: fail(409, "Невідповідний ідентифікатор оплати")
    order.provider_id, order.checkout_url = provider_id, url
    if order.status in {"dispatching", "uncertain"}: order.status = "open"
    db.commit()
    return order_data(order)


def moment(value):
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if result.tzinfo is None: raise ValueError()
        return result.astimezone(timezone.utc).replace(tzinfo=None)
    except (ValueError, TypeError, AttributeError):
        fail(400, "Некоректна дата оплати Monobank")


def next_month(value):
    month, year = (1, value.year + 1) if value.month == 12 else (value.month + 1, value.year)
    return value.replace(year=year, month=month, day=min(value.day, calendar.monthrange(year, month)[1]))


def paid_period_end(charged, next_charge):
    # Preserve the bank's month-end / DST anchor without granting an unpaid future cycle.
    # E.g. a Jan-31 schedule charges Feb-28 then Mar-31, rather than Mar-28.
    candidate = moment(next_charge) if next_charge else None
    if candidate and timedelta(days=27) <= candidate - charged <= timedelta(days=32):
        return candidate
    return next_month(charged)


def check_amount(order, value):
    if type(value.get("amount")) is not int or value["amount"] != order.amount_minor or value.get("ccy") != gateway.CURRENCIES[order.currency]:
        fail(400, "Сума або валюта Monobank не відповідає замовленню")


def receipt(db, order, reference, *, period_end=None):
    if db.get(BillingReceipt, reference): return False
    db.add(BillingReceipt(id=reference, workspace_id=order.workspace_id, order_id=order.id,
        amount_minor=order.amount_minor, currency=order.currency, period_end=period_end))
    order.status, order.paid_at = "paid", order.paid_at or datetime.now(UTC).replace(tzinfo=None)
    order.payment_reference = order.payment_reference or reference
    record_audit(db, order.workspace_id, "billing", order.id, "payment_verified", {"reference": reference, "amount_minor": order.amount_minor, "currency": order.currency, "sku": order.sku})
    db.add(SyncLog(workspace_id=order.workspace_id, destination="billing", status="success",
        message=f"Monobank: оплату {order.sku} підтверджено, {order.amount_minor / 100:.2f} {order.currency.upper()}", snapshot={"title": order.sku, "payment_reference": reference}))
    db.flush()
    return True


def settle_subscription(db, order):
    remote = gateway.subscription(order.provider_id)
    if remote.get("subscriptionId") != order.provider_id or remote.get("interval") != "1m": fail(400, "Невідповідна підписка Monobank")
    check_amount(order, remote)
    rows = gateway.payments(order.provider_id, (order.created_at - timedelta(minutes=1)).isoformat() + "Z")
    contract = db.get(BillingContract, order.provider_id)
    is_addon = order.sku.startswith("addon_")
    if not contract:
        contract = BillingContract(id=order.provider_id, workspace_id=order.workspace_id, order_id=order.id,
            sku=order.sku, quantity=order.quantity, amount_minor=order.amount_minor, test_mode=order.test_mode)
        db.add(contract)
    if remote.get("status") not in {"active", "cancelled"}: fail(400, "Невідомий статус підписки Monobank")
    contract.status = remote["status"]
    contract.cancel_at_period_end = remote["status"] == "cancelled"
    contract.updated_at = datetime.now(UTC).replace(tzinfo=None)
    for row in rows:
        if row.get("status") != "success": continue
        check_amount(order, row)
        charged = moment(row.get("chargedAt"))
        if charged < order.created_at - timedelta(minutes=5) or charged > datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=5): fail(400, "Дата платежу не відповідає замовленню")
        end = paid_period_end(charged, remote.get("nextChargeDate"))
        reference = hashlib.sha256(("mono-sub:" + order.provider_id + ":" + charged.isoformat()).encode()).hexdigest()
        if receipt(db, order, reference, period_end=end):
            contract.paid_until = max(contract.paid_until or end, end)
            # If addon, update workspace addons
            if is_addon and contract.status == "active":
                workspace = db.get(Workspace, order.workspace_id)
                addon_name = order.sku.removeprefix("addon_")
                saved = db.get(WorkspaceAddon, (workspace.id, addon_name.lower()))
                if saved is None:
                    saved = WorkspaceAddon(workspace_id=workspace.id, code=addon_name.lower())
                    db.add(saved)
                saved.enabled = True
    db.flush()


def settle_invoice(db, order):
    remote = gateway.invoice(order.provider_id)
    if remote.get("invoiceId") != order.provider_id or remote.get("reference") != order.id:
        fail(400, "Невідповідний рахунок Monobank")
    check_amount(order, remote)
    status = remote.get("status")
    if status == "success" and remote.get("finalAmount") == order.amount_minor:
        reference = "mono-invoice:" + order.provider_id
        if not db.get(BillingReceipt, reference):
            from app.services.tickets import fulfill_pack
            fulfill_pack(db, order.ticket_request_id, reference, allow_locked=True)
            receipt(db, order, reference)
    elif order.status != "paid" and status in {"expired", "failure", "reversed"}:
        order.status = "expired" if status == "expired" else "failed"
        order.last_error = str(remote.get("failureReason") or "Рахунок не оплачено")[:500]
    elif order.status == "paid" and (status == "reversed" or remote.get("finalAmount", order.amount_minor) < order.amount_minor):
        # Consumed tickets cannot be silently made negative; support reconciles refunds.
        order.status = "review_required"
        order.last_error = "Monobank повідомив про повернення. Потрібна перевірка використаних квитків підтримкою"
        db.add(SyncLog(workspace_id=order.workspace_id, destination="billing", status="error", message=order.last_error, snapshot={"title": order.sku}))


def refresh_order(db, order, *, hint=None):
    workspace = db.get(Workspace, order.workspace_id)
    lock_workspace(db, workspace, allow_locked=True)
    db.refresh(order)
    if order.test_mode != settings.monobank_test_mode or gateway.merchant_id() != order.merchant_id:
        fail(409, "Обліковий запис Monobank не відповідає цьому замовленню")
    if hint:
        identifier = hint.get("subscriptionId" if order.mode == "subscription" else "invoiceId")
        if identifier and (not isinstance(identifier, str) or len(identifier) > 180): fail(400, "Некоректний ідентифікатор Monobank")
        if identifier and order.provider_id and identifier != order.provider_id: fail(400, "Webhook не відповідає замовленню")
        if not order.provider_id and identifier: order.provider_id = identifier
    if not order.provider_id:
        if order.status == "dispatching":
            order.status = "uncertain"
            order.last_error = "Очікуємо відповідь банку. Повторне створення оплати заблоковано"
        db.commit()
        return order_data(order)
    if order.mode == "subscription": settle_subscription(db, order)
    else: settle_invoice(db, order)
    if order.status in {"dispatching", "uncertain"}: order.status = "open"
    order.next_check_at = datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=15 if order.mode == "subscription" else (60 if order.status == "paid" else 2))
    if order.status not in {"failed", "review_required"}: order.last_error = ""
    db.flush(); reconcile(db, workspace); db.commit()
    return order_data(order)


def webhook(db, order, payload, body, kind):
    result = refresh_order(db, order, hint=payload)
    # Receipts, rather than callback body hashes, deduplicate recurring payments.
    # Some providers can repeat identical callback bodies in different billing cycles.
    identifier = hashlib.sha256(order.id.encode() + kind.encode() + body).hexdigest()
    if not db.get(BillingEvent, identifier):
        db.add(BillingEvent(id=identifier, event_type="monobank." + kind)); db.commit()
    return {"received": True}
