import asyncio
from datetime import UTC, datetime, timedelta
import time
from unittest.mock import AsyncMock

import pyotp
import pytest
from sqlalchemy import func, select

from app.config import settings
from app.models.engagement import ActivityCounter, SecurityIncident, SecurityNotification, WorkspaceProtection
from app.models.saas import Card, Membership, User, Workspace
from app.services import lockdown, security_notifications
from app.services.passwords import hash_password
from test_saas import environment, product, register_user

PASSWORD = "Phase-two-test-password!"
PASSWORD_HASH = hash_password(PASSWORD)


@pytest.fixture
def phase2(environment, monkeypatch):
    client, factory = environment
    monkeypatch.setattr(security_notifications, "SessionLocal", factory)
    identity = register_user(client, factory, "phase2@example.com")
    wid, user_id = identity["workspaces"][0]["id"], identity["user"]["id"]
    with factory() as db:
        db.get(User, user_id).hashed_password = PASSWORD_HASH
        db.commit()
    return client, factory, identity, "/api/v1/workspaces/" + wid


def activate(phase2):
    client, factory, identity, base = phase2
    with factory() as db:
        incident = lockdown.activate(db, db.get(Workspace, identity["workspaces"][0]["id"]), identity["user"]["id"], "test_incident")
        return incident.id


def test_fifty_achievements_credit_real_actions_and_not_failed_or_replayed_exports(phase2):
    client, factory, identity, base = phase2
    initial = client.get(base + "/achievements").json()
    assert initial["total"] == len(initial["items"]) == 50 and initial["earned"] == 0
    assert len({item["id"] for item in initial["items"]}) == 50
    card = client.post(base + "/products", json=product()).json()
    assert client.post(base + "/export/csv", json={"card_ids": [card["id"]]}).status_code == 409
    assert client.post(base + "/products/confirm", json={"card_ids": [card["id"]]}).status_code == 200
    for _ in range(2):
        assert client.post(base + "/export/csv", json={"card_ids": [card["id"]]}).status_code == 200
    with factory() as db:
        counts = dict(db.execute(select(ActivityCounter.metric, ActivityCounter.value).where(ActivityCounter.user_id == identity["user"]["id"])).all())
        assert counts["products_created"] == counts["products_reviewed"] == counts["exported_versions"] == counts["export_batches"] == counts["active_days"] == 1
    assert client.get(base + "/leaderboard").json()["items"] == []
    assert client.patch("/api/v1/preferences", json={"leaderboard_opt_in": True}).status_code == 200
    board = client.get(base + "/leaderboard").json()
    assert board["scope"] == "workspace" and board["items"][0]["exported_versions"] == 1
    assert "email" not in board["items"][0]
    client.patch("/api/v1/preferences", json={"leaderboard_opt_in": False})
    assert not client.get(base + "/leaderboard").json()["items"]


def test_authenticated_spam_freezes_reads_writes_and_other_members_but_not_recovery(phase2, monkeypatch):
    client, factory, identity, base = phase2
    monkeypatch.setattr(settings, "security_mutations_per_minute", 2)
    for number in range(2):
        assert client.post(base + "/products", json=product(str(number))).status_code == 200
    blocked = client.post(base + "/products", json=product("blocked"))
    assert blocked.status_code == 423 and blocked.json()["severity"] == "security"
    assert client.get(base + "/products").status_code == 423
    assert client.get(base + "/subscription").status_code == 423
    status = client.get(base + "/security/status").json()
    assert status["locked"] and status["can_unlock"]
    assert client.post(base + "/security/unlock", json={"incident_id": status["incident_id"], "password": "wrong"}).status_code == 403
    assert client.post(base + "/security/unlock", json={"incident_id": status["incident_id"], "password": PASSWORD}).status_code == 200
    assert client.get(base + "/products").json()["total"] == 2
    with factory() as db:
        assert db.get(SecurityIncident, status["incident_id"]).unlocked_by == identity["user"]["id"]


def test_outside_user_cannot_trigger_tenant_lock_and_manager_cannot_unlock(phase2, monkeypatch):
    client, factory, owner, base = phase2
    monkeypatch.setattr(settings, "security_denials_per_minute", 2)
    client.post("/api/v1/auth/logout")
    outsider = register_user(client, factory, "outside@example.com")
    for _ in range(3):
        assert client.get(base + "/products").status_code == 404
    with factory() as db:
        workspace_id = owner["workspaces"][0]["id"]
        assert db.get(Workspace, workspace_id).security_locked_at is None
        db.add(Membership(workspace_id=workspace_id, user_id=outsider["user"]["id"], role="worker"))
        db.commit()
    assert client.post(base + "/products/confirm", json={"card_ids": ["nonexistent"]}).status_code == 403
    assert client.post(base + "/products/confirm", json={"card_ids": ["nonexistent"]}).status_code == 423
    status = client.get(base + "/security/status").json()
    assert status["locked"] and not status["can_unlock"]
    assert client.post(base + "/security/unlock", json={"incident_id": status["incident_id"], "password": PASSWORD}).status_code == 403


def test_totp_has_one_use_codes_and_password_cannot_bypass_enabled_factor(phase2):
    client, factory, identity, base = phase2
    setup = client.post(base + "/security/totp/setup", json={"password": PASSWORD})
    assert setup.status_code == 200, setup.text
    secret = setup.json()["secret"]
    confirmed = client.post(base + "/security/totp/confirm", json={"code": pyotp.TOTP(secret).now()})
    assert confirmed.status_code == 200, confirmed.text
    recovery = confirmed.json()["recovery_codes"]
    assert len(recovery) == 10 and len(set(recovery)) == 10
    incident_id = activate(phase2)
    assert client.post(base + "/security/unlock", json={"incident_id": incident_id, "password": PASSWORD}).status_code == 403
    assert client.post(base + "/security/unlock", json={"incident_id": incident_id, "code": pyotp.TOTP(secret).now()}).status_code == 403
    assert client.post(base + "/security/unlock", json={"incident_id": incident_id, "recovery_code": recovery[0]}).status_code == 200
    second = activate(phase2)
    assert client.post(base + "/security/unlock", json={"incident_id": second, "recovery_code": recovery[0]}).status_code == 403
    future_code = pyotp.TOTP(secret).at(int(time.time()) + 30)
    assert client.post(base + "/security/unlock", json={"incident_id": second, "code": future_code}).status_code == 200
    with factory() as db:
        config = db.get(WorkspaceProtection, identity["workspaces"][0]["id"])
        assert secret not in config.totp_secret_encrypted and len(config.recovery_hashes) == 9


def test_security_outbox_never_claims_unconfigured_delivery_and_redacts_payload(phase2, monkeypatch):
    client, factory, identity, base = phase2
    incident_id = activate(phase2)
    monkeypatch.setattr(settings, "smtp_host", "")
    assert asyncio.run(security_notifications.process_one())
    status = client.get(base + "/security/status").json()
    assert status["notifications"][0]["status"] == "unconfigured"
    assert "token_digest" not in str(status) and "payload_encrypted" not in str(status)
    monkeypatch.setattr(settings, "smtp_host", "smtp.test.invalid")
    monkeypatch.setattr(settings, "smtp_from", "test@example.com")
    deliver = AsyncMock()
    monkeypatch.setattr(security_notifications, "deliver", deliver)
    with factory() as db:
        row = db.scalar(select(SecurityNotification).where(SecurityNotification.incident_id == incident_id))
        row.next_attempt_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()
    assert asyncio.run(security_notifications.process_one())
    deliver.assert_awaited_once()
    with factory() as db:
        row = db.scalar(select(SecurityNotification).where(SecurityNotification.incident_id == incident_id))
        assert row.status == "sent" and row.payload_encrypted is None


def test_all_four_error_levels_have_stable_machine_readable_contract():
    from app.services.error_levels import event_severity, http_severity
    assert event_severity("pending", "prom") == "info"
    assert event_severity("missing", "catalog") == "warning"
    assert event_severity("error", "prom_api") == "critical"
    assert http_severity(423) == "security"


def test_ai_inflight_result_waits_for_unlock_without_another_paid_call(phase2, monkeypatch):
    from app.models.saas import Batch, BatchItem
    from app.schemas.saas import CardInput
    from app.services import queue
    from test_generation import photo, ready
    client, factory, identity, base = phase2
    ready(monkeypatch)
    uploaded = client.post(base + "/batches", files={"files": ("photo.png", photo())})
    assert uploaded.status_code == 200, uploaded.text
    async def finish_provider(*args):
        activate(phase2)
        return CardInput.model_validate(product("AI-STAGED"))
    provider = AsyncMock(side_effect=finish_provider)
    monkeypatch.setattr(queue, "generate_card", provider)
    assert asyncio.run(queue.process_one())
    with factory() as db:
        item = db.scalar(select(BatchItem))
        assert item.status == "queued" and item.staged_result["sku"] == "AI-STAGED"
        assert db.scalar(select(func.count()).select_from(Card)) == 0
    assert not asyncio.run(queue.process_one())
    incident = client.get(base + "/security/status").json()["incident_id"]
    assert client.post(base + "/security/unlock", json={"incident_id": incident, "password": PASSWORD}).status_code == 200
    assert asyncio.run(queue.process_one())
    provider.assert_awaited_once()
    with factory() as db:
        assert db.scalar(select(Batch)).status == "completed"
        assert db.scalar(select(BatchItem)).staged_result is None
        assert db.scalar(select(ActivityCounter.value).where(ActivityCounter.metric == "generated_products")) == 1


def test_supplier_queue_pauses_and_resumes_without_losing_pending_rows(phase2, monkeypatch):
    from app.models.supplier_import import SupplierImport, SupplierImportRow
    from app.schemas.saas import CardInput
    from app.services import supplier_queue
    client, factory, identity, base = phase2
    monkeypatch.setattr(supplier_queue, "SessionLocal", factory)
    with factory() as db:
        job = SupplierImport(workspace_id=identity["workspaces"][0]["id"], user_id=identity["user"]["id"], supplier_name="Supplier", filename="source.csv", status="queued", total=1)
        db.add(job); db.flush()
        db.add(SupplierImportRow(import_id=job.id, row_number=1, raw=["SUP-1"], sku="SUP-1", action="create", data=CardInput.model_validate(product("SUP-1")).model_dump(mode="json")))
        db.commit()
    incident = activate(phase2)
    assert not supplier_queue.process_one()
    with factory() as db:
        assert db.scalar(select(SupplierImportRow)).status == "pending"
    client.post(base + "/security/unlock", json={"incident_id": incident, "password": PASSWORD})
    assert supplier_queue.process_one()
    with factory() as db:
        assert db.scalar(select(SupplierImport)).status == "completed"
        assert db.scalar(select(ActivityCounter.value).where(ActivityCounter.metric == "imported_products")) == 1


def test_credits_roll_back_with_action_and_concurrent_receipts_credit_once(phase2):
    from concurrent.futures import ThreadPoolExecutor
    from app.services.achievements import credit
    from app.services.product_lifecycle import audit_context
    client, factory, identity, base = phase2
    wid, uid = identity["workspaces"][0]["id"], identity["user"]["id"]
    with factory() as db:
        audit_context(db, db.get(User, uid))
        db.add(Card(workspace_id=wid, sku="ROLLBACK", title="Rollback", description="", attributes={}, image_urls=[]))
        db.flush()
        db.rollback()
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(ActivityCounter)) == 0
    def receipt(_):
        with factory() as db:
            result = credit(db.connection(), wid, uid, "exported_versions", "same-version-and-channel")
            db.commit()
            return result
    with ThreadPoolExecutor(max_workers=4) as pool:
        assert sum(pool.map(receipt, range(8))) == 1
    with factory() as db:
        assert db.scalar(select(ActivityCounter.value).where(ActivityCounter.metric == "exported_versions")) == 1


def test_notification_link_rotation_expiry_and_single_incident_scope(phase2):
    import json
    from app.services.security import cipher
    client, factory, identity, base = phase2
    incident = activate(phase2)
    def token():
        with factory() as db:
            row = db.scalar(select(SecurityNotification).where(SecurityNotification.incident_id == incident, SecurityNotification.status == "pending").order_by(SecurityNotification.created_at.desc()))
            return json.loads(cipher().decrypt(row.payload_encrypted.encode()))["token"]
    previous = token()
    assert client.post(base + "/security/notify").status_code == 200
    current = token()
    assert previous != current
    assert client.post(base + "/security/unlock", json={"incident_id": incident, "notification_token": previous}).status_code == 403
    assert client.post(base + "/security/unlock", json={"incident_id": incident, "notification_token": current}).status_code == 200
    new_incident = activate(phase2)
    assert client.post(base + "/security/unlock", json={"incident_id": incident, "notification_token": current}).status_code == 409
    with factory() as db:
        db.get(SecurityIncident, new_incident).token_expires_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()
    incident = new_incident
    expired = token()
    assert client.post(base + "/security/unlock", json={"incident_id": incident, "notification_token": expired}).status_code == 403


def test_passwordless_boss_requires_fresh_verified_login_and_explicit_confirmation(phase2):
    import jwt
    from app.services.security import signing_key
    client, factory, identity, base = phase2
    with factory() as db:
        db.get(User, identity["user"]["id"]).hashed_password = None
        db.commit()
    original = client.cookies.get("pim_session")
    claims = jwt.decode(original, signing_key(), algorithms=["HS256"], audience="sku-prim-api", issuer="sku-prim")
    claims["iat"] = int(time.time()) - 600
    client.cookies.clear()
    client.cookies.set("pim_session", jwt.encode(claims, signing_key(), algorithm="HS256"))
    assert not client.get(base + "/security/status").json()["recent_login_available"]
    assert client.post(base + "/security/totp/setup", json={"recent_login_confirmation": True}).status_code == 403
    incident = activate(phase2)
    assert client.post(base + "/security/unlock", json={"incident_id": incident, "recent_login_confirmation": True}).status_code == 403
    client.cookies.clear(); client.cookies.set("pim_session", original)
    assert client.get(base + "/security/status").json()["recent_login_available"]
    assert client.post(base + "/security/unlock", json={"incident_id": incident}).status_code == 403
    assert client.post(base + "/security/unlock", json={"incident_id": incident, "recent_login_confirmation": True}).status_code == 200


def test_notification_retries_are_bounded_and_corrupt_payload_cannot_block_outbox(phase2, monkeypatch):
    client, factory, identity, base = phase2
    monkeypatch.setattr(settings, "smtp_host", "smtp.test.invalid")
    monkeypatch.setattr(settings, "smtp_from", "test@example.com")
    deliver = AsyncMock(side_effect=RuntimeError("Private provider detail"))
    monkeypatch.setattr(security_notifications, "deliver", deliver)
    incident = activate(phase2)
    for attempt in range(1, 4):
        with factory() as db:
            row = db.scalar(select(SecurityNotification).where(SecurityNotification.incident_id == incident))
            row.next_attempt_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
            db.commit()
        assert asyncio.run(security_notifications.process_one())
        with factory() as db:
            row = db.scalar(select(SecurityNotification).where(SecurityNotification.incident_id == incident))
            assert row.attempts == attempt
    assert not asyncio.run(security_notifications.process_one())
    assert deliver.await_count == 3
    status = client.get(base + "/security/status").json()
    assert status["notifications"][0]["status"] == "exhausted" and "Private provider detail" not in str(status)
    client.post(base + "/security/notify")
    with factory() as db:
        row = db.scalar(select(SecurityNotification).where(SecurityNotification.status == "pending"))
        row.payload_encrypted = "corrupted-ciphertext"
        db.commit()
    assert asyncio.run(security_notifications.process_one())
    assert not asyncio.run(security_notifications.process_one())


def test_non_ascii_totp_is_a_validation_warning_not_a_server_failure(phase2):
    client, factory, identity, base = phase2
    result = client.post(base + "/security/totp/confirm", json={"code": "١٢٣٤٥٦"})
    assert result.status_code == 422 and result.json()["severity"] == "warning"


def test_parallel_preference_edits_preserve_other_fields(phase2):
    from concurrent.futures import ThreadPoolExecutor
    client, factory, identity, base = phase2
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda change: client.patch("/api/v1/preferences", json=change), [{"mascot_enabled": False}, {"leaderboard_opt_in": True}]))
    assert all(response.status_code == 200 for response in results)
    assert client.get("/api/v1/auth/me").json()["user"]["preferences"] == {"mascot_enabled": False, "leaderboard_opt_in": True}


def test_prom_inflight_receipt_is_saved_and_lock_stops_next_dispatch(phase2, monkeypatch):
    import httpx
    from app.models.saas import SyncLog
    from test_prom_integration import remote, transport
    client, factory, identity, base = phase2
    client.put(base + "/prom/connection", json={"prom_api_token": "phase2-test-token"})
    cards = [client.post(base + "/products", json=product("SKU-" + str(index))).json() for index in range(2)]
    client.post(base + "/products/confirm", json={"card_ids": [card["id"] for card in cards]})
    requests = []
    def handler(request):
        requests.append(request)
        if request.method == "GET":
            return httpx.Response(200, json=remote())
        activate(phase2)
        return httpx.Response(200, json={"processed_ids": [123], "errors": {}})
    transport(monkeypatch, handler)
    response = client.post(base + "/prom/sync", json={"card_ids": [card["id"] for card in cards], "request_key": "phase2-inflight-001"})
    assert response.status_code == 200, response.text
    assert len(requests) == 2
    assert [row["status"] for row in response.json()["items"]] == ["success", "error"]
    assert response.json()["items"][1]["http_status"] == 423
    with factory() as db:
        assert db.scalar(select(ActivityCounter.value).where(ActivityCounter.metric == "exported_versions")) == 1
        assert db.scalar(select(SyncLog).where(SyncLog.severity == "security"))
        assert db.get(Card, cards[0]["id"]).prom_product_id is None
