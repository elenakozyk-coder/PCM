import pytest
from sqlalchemy import select, func

from app.models.saas import Card, ExportRun, Membership, SyncLog
from app.services.export_validation import build_report, inspect_product
from test_saas import environment, login, product, register_user


@pytest.mark.parametrize("price", [None, "0", "-1", "NaN", "Infinity", "invalid"])
def test_prom_preflight_rejects_prices_without_calling_remote_api(price):
    problems = inspect_product({**product(), "price": price}, "prom")
    assert any(p["code"] == "invalid_price" and p["severity"] == "error" for p in problems)


def test_channel_rules_do_not_invent_price_requirements_for_spreadsheets():
    for destination in ("xlsx", "csv", "google_sheets"):
        assert not any(p["severity"] == "error" for p in inspect_product(product(price=None), destination))
    data = {**product(), "id": "card", "description": "<p><br></p>", "category": ""}
    report = build_report([data], ["prom", "csv"])
    assert not report["valid"] and report["local_only"]
    assert any(p["code"] == "required" and p["field"] == "description" for p in report["items"][0]["checks"][0]["issues"])
    assert report["warnings"] > 0
    report = build_report([{**product(), "id": str(n)} for n in range(51)], ["prom"], prom_configured=True)
    assert any(p["code"] == "batch_limit" for p in report["channels"][0]["issues"])


def test_preflight_is_local_tenant_scoped_and_does_not_confirm_or_create_exports(environment, monkeypatch):
    client, factory = environment
    identity = register_user(client, factory)
    wid = identity["workspaces"][0]["id"]
    base = "/api/v1/workspaces/" + wid
    card = client.post(base + "/products", json=product(price="0")).json()
    with factory() as db:
        logs = db.scalar(select(func.count()).select_from(SyncLog))
    report = client.post(base + "/exports/validate", json={"card_ids": [card["id"]], "destinations": ["prom", "xlsx"]})
    assert report.status_code == 200, report.text
    report = report.json()
    assert report["items"][0]["sku"] == card["sku"] and not report["valid"]
    assert report["items"][0]["checks"][1]["valid"]
    with factory() as db:
        assert db.get(Card, card["id"]).status == "draft"
        assert db.scalar(select(func.count()).select_from(ExportRun)) == 0
        assert db.scalar(select(func.count()).select_from(SyncLog)) == logs
        member = db.scalar(select(Membership).where(Membership.workspace_id == wid))
        member.role = "worker"
        db.commit()
    assert client.post(base + "/exports/validate", json={"card_ids": [card["id"]], "destinations": ["xlsx"]}).status_code == 403
    login(client)
    assert client.post(base + "/exports/validate", json={"card_ids": [card["id"]], "destinations": ["xlsx"]}).status_code == 404


def test_guest_and_sheets_readiness_and_html_empty_description(environment):
    client, factory = environment
    identity = login(client)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    card = client.post(base + "/products", json=product(description="<p> </p>")).json()
    assert client.post(base + "/products/confirm", json={"card_ids": [card["id"]]}).status_code == 422
    result = client.post(base + "/exports/validate", json={"card_ids": [card["id"]], "destinations": ["google_sheets"]}).json()
    assert {item["code"] for item in result["channels"][0]["issues"]} == {"account_required", "connection_missing", "service_account_missing"}
