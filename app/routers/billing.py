import secrets
from sqlalchemy import select
from fastapi import APIRouter, Depends, Request, Body
from pydantic import BaseModel, ConfigDict, StrictBool
from starlette.concurrency import run_in_threadpool
from sqlalchemy.orm import Session
from app.database.session import get_db
from app.config import settings
from app.models.billing import BillingContract, CheckoutOrder
from app.models.saas import User, Workspace
from app.schemas.billing import CheckoutInput
from app.services import billing, monobank_gateway as gateway
from app.services.security import current_user, workspace_access, require_account, require_owner, fail, rate_limit
from app.services.saas_core import lock_workspace
from app.services.product_lifecycle import record_audit
from app.services.plans import ADDONS

router = APIRouter(prefix="/api/v1", tags=["Payments"])


def boss(db, workspace, user):
    require_account(user); require_owner(db, workspace, user)


def billing_workspace(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    identifier = request.path_params.get("workspace_id") or request.query_params.get("workspace_id") or user.workspace_id
    if not identifier:
        from app.models.saas import Membership
        identifier = db.scalar(select(Membership.workspace_id).where(Membership.user_id == user.id).order_by(Membership.id))
    if not identifier: fail(404, "Робочий простір не знайдено")
    return workspace_access(str(identifier), request, user, db)


class AddonToggle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: StrictBool


@router.get("/billing/plans")
@router.get("/workspaces/{workspace_id}/billing/plans")
def billing_plans(workspace: Workspace = Depends(billing_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    boss(db, workspace, user)
    from app.services.plans import catalogue
    plans = catalogue()
    return {"plans": [{"id": name, "name": name, "price_eur": plans[name]["price"], **plans[name]}
                      for name in ("START", "GROWTH", "SCALE")]}


@router.get("/billing/summary")
@router.get("/workspaces/{workspace_id}/billing/summary")
def billing_summary(workspace: Workspace = Depends(billing_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    boss(db, workspace, user)
    return billing.subscription_summary(db, workspace)


def bank_call(action):
    try: return action()
    except gateway.MonobankError as error: fail(error.status, error.message)


@router.get("/workspaces/{workspace_id}/billing")
def details(workspace: Workspace = Depends(workspace_access), user: User = Depends(current_user), db: Session = Depends(get_db)):
    boss(db, workspace, user)
    return billing.overview(db, workspace)


@router.get("/addons")
@router.get("/billing/addons")
@router.get("/workspaces/{workspace_id}/addons")
@router.get("/workspaces/{workspace_id}/billing/addons")
def list_addons(workspace: Workspace = Depends(billing_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    boss(db, workspace, user)
    return {"addons": billing.workspace_addons(db, workspace.id)}


@router.post("/addons/{addon_id}/toggle")
@router.post("/billing/addons/{addon_id}/toggle")
@router.post("/workspaces/{workspace_id}/addons/{addon_id}/toggle")
@router.post("/workspaces/{workspace_id}/billing/addons/{addon_id}/toggle")
def toggle_addon(addon_id: str, payload: AddonToggle | None = Body(default=None), enabled: bool | None = None,
                 workspace: Workspace = Depends(billing_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    boss(db, workspace, user)
    if payload is not None:
        if enabled is not None and enabled != payload.enabled: fail(422, "Суперечливий стан доповнення")
        enabled = payload.enabled
    # Persists a subscription selection, without inventing a successful bank payment.
    return billing.toggle_workspace_addon(db, workspace, addon_id, enabled)


@router.post("/workspaces/{workspace_id}/billing/checkout", status_code=201)
def checkout(payload: CheckoutInput, workspace: Workspace = Depends(workspace_access), user: User = Depends(current_user), db: Session = Depends(get_db)):
    boss(db, workspace, user)
    rate_limit(db, "checkout:" + workspace.id, 20, 3600)
    return bank_call(lambda: billing.create_checkout(db, workspace, user, payload))


@router.post("/workspaces/{workspace_id}/billing/orders/{order_id}/refresh")
@router.post("/workspaces/{workspace_id}/billing/orders/{order_id}/retry")
def refresh_order(order_id: str, workspace: Workspace = Depends(workspace_access), user: User = Depends(current_user), db: Session = Depends(get_db)):
    boss(db, workspace, user)
    rate_limit(db, "checkout-refresh:" + workspace.id, 60, 3600)
    order = db.get(CheckoutOrder, order_id)
    if not order or order.workspace_id != workspace.id: fail(404, "Замовлення не знайдено")
    return bank_call(lambda: billing.refresh_order(db, order))


@router.post("/workspaces/{workspace_id}/billing/contracts/{contract_id}/cancel")
def cancel(contract_id: str, workspace: Workspace = Depends(workspace_access), user: User = Depends(current_user), db: Session = Depends(get_db)):
    boss(db, workspace, user)
    rate_limit(db, "checkout-cancel:" + workspace.id, 20, 3600)
    contract = db.get(BillingContract, contract_id)
    if not contract or contract.workspace_id != workspace.id or contract.test_mode != settings.monobank_test_mode: fail(404, "Підписку не знайдено")
    order = db.get(CheckoutOrder, contract.order_id)
    if gateway.merchant_id() != order.merchant_id: fail(409, "Невідповідний мерчант Monobank")
    bank_call(lambda: gateway.cancel(contract.id))
    bank_call(lambda: billing.refresh_order(db, order))
    record_audit(db, workspace.id, "billing", order.id, "subscription_renewal_cancelled", {"subscription_id": contract.id})
    db.commit()
    return {"message": "Автопоновлення вимкнено. Оплачений доступ збережено до кінця періоду"}


@router.post("/workspaces/{workspace_id}/billing/orders/{order_id}/abandon")
def abandon(order_id: str, workspace: Workspace = Depends(workspace_access), user: User = Depends(current_user), db: Session = Depends(get_db)):
    boss(db, workspace, user)
    rate_limit(db, "checkout-abandon:" + workspace.id, 20, 3600)
    lock_workspace(db, workspace)
    order = db.get(CheckoutOrder, order_id)
    if not order or order.workspace_id != workspace.id or order.test_mode != settings.monobank_test_mode: fail(404, "Замовлення не знайдено")
    if order.status == "cancelled": return billing.order_data(order)
    if order.status != "open" or not order.provider_id: fail(409, "Скасувати можна лише відомий неоплачений рахунок; спочатку звірте статус")
    if gateway.merchant_id() != order.merchant_id: fail(409, "Невідповідний мерчант Monobank")
    bank_call(lambda: gateway.remove_unpaid(order.provider_id, order.mode))
    order.status, order.last_error = "cancelled", "Неоплачене замовлення скасовано банком"
    contract = db.get(BillingContract, order.provider_id)
    if contract: contract.status, contract.cancel_at_period_end = "cancelled", True
    record_audit(db, workspace.id, "billing", order.id, "unpaid_checkout_cancelled", {"provider_id": order.provider_id})
    db.commit()
    return billing.order_data(order)


def handle_webhook(db, order_id, payload, body, kind):
    order = db.get(CheckoutOrder, order_id)
    if not order: fail(404, "Замовлення не знайдено")
    return bank_call(lambda: billing.webhook(db, order, payload, body, kind))


@router.post("/billing/monobank/{order_id}/{capability}/{kind}", include_in_schema=False)
async def monobank_webhook(order_id: str, capability: str, kind: str, request: Request, db: Session = Depends(get_db)):
    if len(order_id) != 32 or len(capability) != 64 or kind not in {"invoice", "charge", "status"} or not secrets.compare_digest(capability, gateway.callback_token(order_id)):
        fail(404, "Не знайдено")
    body = await request.body()
    payload = await run_in_threadpool(bank_call, lambda: gateway.verify(body, request.headers.get("x-sign", "")))
    return await run_in_threadpool(handle_webhook, db, order_id, payload, body, kind)
