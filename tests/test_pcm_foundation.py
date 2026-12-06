from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError
from sqlalchemy.schema import CreateTable

from app.models.enterprise import AuditLog, SeatRequest, TeamInvitation
from app.models.saas import Card, Membership, User, Workspace
from app.services import supplier_queue
from app.services.product_lifecycle import audit_context
from app.services.team import fulfill_seat_request
from app.services.trash import purge_expired_trash
from test_saas import environment, product, register_user


@pytest.fixture
def pcm(environment, monkeypatch):
    client, factory = environment
    monkeypatch.setattr(supplier_queue, "SessionLocal", factory)
    identity = register_user(client, factory, "boss@example.com")
    wid = identity["workspaces"][0]["id"]
    return client, factory, identity, "/api/v1/workspaces/" + wid


def member(pcm, role):
    client, factory, owner, base = pcm
    client.post("/api/v1/auth/logout")
    identity = register_user(client, factory, role + "@example.com")
    with factory() as db:
        db.add(Membership(workspace_id=owner["workspaces"][0]["id"], user_id=identity["user"]["id"], role=role))
        db.commit()
    return identity


def test_dynamic_documents_roundtrip_and_old_edit_preserves_new_fields(pcm):
    client, _, _, base = pcm
    data = product(attributes={"sizes": [36, 38], "waterproof": True, "spec": {"ports": 3, "voltage": None}},
                   translations={"uk": {"title": "Назва", "description": "Український опис"}, "ru": {"title": "Название"}},
                   seo_tags=[" взуття ", "взуття", "sport"], marketplaces={"prom": True, "rozetka": False, "allo": True})
    response = client.post(base + "/products", json=data)
    assert response.status_code == 200, response.text
    card = response.json()
    assert card["attributes"] == data["attributes"] and card["seo_tags"] == ["взуття", "sport"]
    edited = client.put(base + "/products/" + card["id"], json={**product(title="Зміна старим клієнтом"), "version": card["version"]})
    assert edited.status_code == 200, edited.text
    assert edited.json()["translations"] == card["translations"] and edited.json()["marketplaces"] == data["marketplaces"]
    assert edited.json()["seo_tags"] == card["seo_tags"]


@pytest.mark.parametrize("changes", [
    {"attributes": {"bad": float("inf")}}, {"attributes": {"x": {"y": {"z": [1]}}}, "marketplaces": {"prom": "true"}},
    {"translations": {"invalid-locale": {"title": "Name"}}}, {"seo_tags": [""]},
    {"attributes": {"long": "a" * 10001}}, {"marketplaces": {"../api": True}},
])
def test_product_documents_reject_invalid_or_unbounded_values(pcm, changes):
    client, _, _, base = pcm
    if changes.get("attributes", {}).get("bad") == float("inf"):
        # httpx intentionally disallows non-standard JSON; exercise the same validator.
        from app.schemas.saas import CardInput
        with pytest.raises(ValueError):
            CardInput.model_validate(product(**changes))
    else:
        assert client.post(base + "/products", json=product(**changes)).status_code == 422


def test_product_audit_records_actor_diffs_and_rolls_back_with_the_write(pcm):
    client, factory, identity, base = pcm
    card = client.post(base + "/products", json=product()).json()
    changed = client.put(base + "/products/" + card["id"], json={**product(title="Змінена назва"), "version": 1})
    assert changed.status_code == 200
    entries = client.get(base + "/audit-logs?entity_id=" + card["id"]).json()["items"]
    assert {entry["action"] for entry in entries} == {"create", "update"}
    event = next(entry for entry in entries if entry["action"] == "update")
    assert event["actor_id"] == identity["user"]["id"] and event["actor_label"] == "boss@example.com"
    assert event["changes"]["title"] == {"before": card["title"], "after": "Змінена назва"}
    with factory() as db:
        before = db.scalar(select(func.count()).select_from(AuditLog))
        value = db.get(Card, card["id"])
        value.title = "Відкочено"
        db.flush()
        db.rollback()
        assert db.scalar(select(func.count()).select_from(AuditLog)) == before
        assert db.get(Card, card["id"]).title == "Змінена назва"
        entry = db.scalar(select(AuditLog))
        entry.action = "forged"
        with pytest.raises(RuntimeError, match="append-only"):
            db.flush()
        db.rollback()
        with pytest.raises(RuntimeError, match="audit boundary"):
            db.execute(update(Card).values(title="bypass"))
        with pytest.raises(RuntimeError, match="audit boundary"):
            db.execute(delete(AuditLog))


def test_trash_hides_cards_keeps_sku_and_restores_draft_with_quota(pcm):
    client, factory, _, base = pcm
    card = client.post(base + "/products", json=product("RESTORE")).json()
    assert client.post(base + "/products/confirm", json={"card_ids": [card["id"]]}).status_code == 200
    assert client.delete(base + "/products/" + card["id"]).status_code == 200
    assert client.get(base + "/products").json()["total"] == 0
    assert client.post(base + "/products", json=product("RESTORE")).status_code == 409
    assert client.put(base + "/products/" + card["id"], json={**product(), "version": 3}).status_code == 404
    assert client.post(base + "/export/csv", json={"card_ids": [card["id"]]}).status_code == 404
    trashed = client.get(base + "/trash").json()["items"][0]
    with factory() as db:
        workspace = db.get(Workspace, card["workspace_id"])
        assert workspace.product_count == 0
        workspace.product_count = 5000
        db.commit()
    assert client.post(base + "/trash/" + card["id"] + "/restore", json={"version": trashed["version"]}).status_code == 409
    with factory() as db:
        db.get(Workspace, card["workspace_id"]).product_count = 0
        db.commit()
    restored = client.post(base + "/trash/" + card["id"] + "/restore", json={"version": trashed["version"]})
    assert restored.status_code == 200 and restored.json()["status"] == "draft"
    assert client.get(base + "/trash").json()["total"] == 0
    assert client.get(base + "/products").json()["total"] == 1
    actions = {entry["action"] for entry in client.get(base + "/audit-logs?entity_id=" + card["id"]).json()["items"]}
    assert {"trash", "restore"} <= actions


def test_expired_trash_purges_photo_but_preserves_audit(pcm, tmp_path):
    client, factory, _, base = pcm
    card = client.post(base + "/products", json=product()).json()
    image = tmp_path / "kept.jpg"
    image.write_bytes(b"test")
    client.delete(base + "/products/" + card["id"])
    with factory() as db:
        value = db.scalar(select(Card).where(Card.id == card["id"]).execution_options(include_deleted=True))
        value.image_path = image.name
        value.deleted_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(days=31)
        db.commit()
    trash = client.get(base + "/trash").json()["items"][0]
    assert client.post(base + "/trash/" + card["id"] + "/restore", json={"version": trash["version"]}).status_code == 410
    with factory() as db:
        purge_expired_trash(db, tmp_path)
        assert db.scalar(select(Card).where(Card.id == card["id"]).execution_options(include_deleted=True)) is None
        assert db.scalar(select(AuditLog).where(AuditLog.entity_id == card["id"], AuditLog.action == "purge"))
    assert not image.exists()


@pytest.mark.parametrize("method,path,payload", [
    ("post", "/products/confirm", {"card_ids": ["x"]}), ("delete", "/products/x", None),
    ("post", "/export/csv", {"card_ids": ["x"]}), ("post", "/sync", {"card_ids": ["x"], "destinations": ["prom"], "request_key": "operation-123456789"}),
    ("get", "/trash", None), ("get", "/audit-logs", None), ("get", "/supplier-imports", None),
    ("put", "/subscription", {"plan": "PRO"}),
])
def test_worker_cannot_bypass_privileged_routes(pcm, method, path, payload):
    client, _, _, base = pcm
    member(pcm, "worker")
    response = getattr(client, method)(base + path, **({"json": payload} if payload is not None else {}))
    assert response.status_code == 403, response.text
    assert client.post(base + "/products", json=product()).status_code == 200
    identity = client.get("/api/v1/auth/me").json()
    workspace = next(value for value in identity["workspaces"] if base.endswith(value["id"]))
    assert workspace["role"] == "worker" and workspace["permissions"] == ["inventory:read", "products:write"]


def test_manager_can_review_and_restore_but_cannot_manage_team(pcm):
    client, _, _, base = pcm
    member(pcm, "manager")
    card = client.post(base + "/products", json=product()).json()
    assert client.post(base + "/products/confirm", json={"card_ids": [card["id"]]}).status_code == 200
    assert client.post(base + "/export/csv", json={"card_ids": [card["id"]]}).status_code == 200
    assert client.get(base + "/audit-logs").status_code == 200
    assert client.post(base + "/team/invitations", json={"email": "new@example.com", "role": "worker"}).status_code == 403
    assert client.put(base + "/connections", json={"destination": "prom", "token": "api-token"}).status_code == 403


def test_invitations_reserve_separate_role_seats_and_require_matching_email(pcm):
    client, factory, owner, base = pcm
    invite = client.post(base + "/team/invitations", json={"email": "new@example.com", "role": "manager"})
    assert invite.status_code == 201, invite.text
    token = invite.json()["token"]
    assert client.post(base + "/team/invitations", json={"email": "another@example.com", "role": "manager"}).status_code == 409
    assert client.post(base + "/team/invitations", json={"email": "worker@example.com", "role": "worker"}).status_code == 201
    assert client.post("/api/v1/team-invitations/accept", json={"token": token}).status_code == 404
    client.post("/api/v1/auth/logout")
    person = register_user(client, factory, "new@example.com")
    accepted = client.post("/api/v1/team-invitations/accept", json={"token": token})
    assert accepted.status_code == 200, accepted.text
    assert client.post("/api/v1/team-invitations/accept", json={"token": token}).status_code == 200
    state = client.get(base + "/team").json()
    assert state["used"] == {"boss": 1, "manager": 1, "worker": 0}
    assert state["pending"] == {"manager": 0, "worker": 1}
    assert "token_digest" not in str(state)
    with factory() as db:
        assert db.scalar(select(Membership).where(Membership.workspace_id == owner["workspaces"][0]["id"], Membership.user_id == person["user"]["id"])).role == "manager"


def test_boss_cannot_be_removed_and_stale_role_changes_fail(pcm):
    client, factory, owner, base = pcm
    state = client.get(base + "/team").json()
    boss_id = state["members"][0]["id"]
    assert client.delete(base + "/team/members/" + boss_id).status_code == 409
    with factory() as db:
        person = User(email="worker@example.com", full_name="Worker")
        db.add(person); db.flush()
        entry = Membership(workspace_id=owner["workspaces"][0]["id"], user_id=person.id, role="worker")
        db.add(entry); db.commit(); identifier = entry.id
    assert client.patch(base + "/team/members/" + identifier, json={"role": "manager", "expected_role": "worker"}).status_code == 200
    assert client.patch(base + "/team/members/" + identifier, json={"role": "worker", "expected_role": "worker"}).status_code == 409
    assert client.delete(base + "/team/members/" + identifier).status_code == 200


def test_extra_seat_request_does_not_grant_seats_and_verified_fulfillment_is_idempotent(pcm):
    client, factory, owner, base = pcm
    payload = {"role": "manager", "quantity": 2, "request_key": "seat-request-key-123456"}
    response = client.post(base + "/team/seat-requests", json=payload)
    assert response.status_code == 201
    identifier = response.json()["id"]
    assert client.post(base + "/team/seat-requests", json=payload).json()["id"] == identifier
    assert client.post(base + "/team/seat-requests", json={**payload, "quantity": 3}).status_code == 409
    assert client.get(base + "/team").json()["limits"]["manager"] == 1
    assert client.post(base + "/team/seat-requests/" + identifier + "/fulfill", json={"paid": True}).status_code in {404, 405}
    with factory() as db:
        fulfill_seat_request(db, identifier, "verified-test-payment")
        db.commit()
        fulfill_seat_request(db, identifier, "verified-test-payment")
        db.commit()
        assert db.get(Workspace, owner["workspaces"][0]["id"]).extra_manager_seats == 2
    assert client.get(base + "/team").json()["limits"]["manager"] == 3


def test_removed_members_lose_access_with_the_same_jwt(pcm):
    client, factory, owner, base = pcm
    person = member(pcm, "worker")
    assert client.get(base + "/products").status_code == 200
    with factory() as db:
        entry = db.scalar(select(Membership).where(Membership.workspace_id == owner["workspaces"][0]["id"], Membership.user_id == person["user"]["id"]))
        db.delete(entry); db.commit()
    assert client.get(base + "/products").status_code == 404


def test_postgresql_documents_use_native_jsonb_and_text_array():
    sql = str(CreateTable(Card.__table__).compile(dialect=postgresql.dialect()))
    for field in ("attributes", "translations", "marketplaces"):
        assert field + " JSONB" in sql
    assert "seo_tags TEXT[]" in sql


def test_concurrent_manager_invitations_cannot_overbook_the_last_seat(pcm):
    from fastapi import HTTPException
    from app.services.saas_core import lock_workspace
    from app.services.team import ensure_seat
    client, factory, identity, _ = pcm
    wid, user_id = identity["workspaces"][0]["id"], identity["user"]["id"]
    def admit(index):
        with factory() as db:
            try:
                workspace = db.get(Workspace, wid)
                lock_workspace(db, workspace)
                ensure_seat(db, workspace, "manager")
                db.add(TeamInvitation(workspace_id=wid, email=f"concurrent-{index}@example.com", role="manager", token_digest=f"concurrent-{index}",
                                      created_by=user_id, expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(days=1)))
                db.commit()
                return 201
            except HTTPException as exc:
                db.rollback()
                return exc.status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(admit, [1, 2])) == [201, 409]


def test_pending_workers_block_downgrade_and_expired_invites_release_seats(pcm):
    client, factory, _, base = pcm
    assert client.put(base + "/subscription", json={"plan": "STANDARD"}).status_code == 200
    invitations = []
    for number in range(4):
        response = client.post(base + "/team/invitations", json={"email": f"worker{number}@example.com", "role": "worker"})
        assert response.status_code == 201
        invitations.append(response.json()["id"])
    assert client.put(base + "/subscription", json={"plan": "LITE"}).status_code == 409
    with factory() as db:
        db.get(TeamInvitation, invitations[0]).expires_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()
    assert client.put(base + "/subscription", json={"plan": "LITE"}).status_code == 200
    assert client.post(base + "/team/invitations", json={"email": "fifth@example.com", "role": "worker"}).status_code == 409
    assert client.delete(base + "/team/invitations/" + invitations[1]).status_code == 200
    assert client.post(base + "/team/invitations", json={"email": "fifth@example.com", "role": "worker"}).status_code == 201


def test_supplier_worker_uses_audit_actor_and_loses_access_after_demotion(pcm):
    client, factory, identity, base = pcm
    source = b"sku;name;price\nAUDIT-IMPORT;Imported product;12\n"
    uploaded = client.post(base + "/supplier-imports", data={"supplier_name": "Audit Supplier"}, files={"file": ("audit.csv", source)}).json()
    job = client.post(base + "/supplier-imports/" + uploaded["id"] + "/preview", json={"mapping": uploaded["mapping"]}).json()
    started = client.post(base + "/supplier-imports/" + job["id"] + "/start", json={"revision": job["revision"], "request_key": "audit-import-request-key"})
    assert started.status_code == 200
    assert supplier_queue.process_one()
    events = client.get(base + "/audit-logs").json()["items"]
    event = next(entry for entry in events if entry["action"] == "create")
    assert event["actor_id"] == identity["user"]["id"] and event["source"] == "supplier_import"
    # Imported SKU in trash is rejected in preview instead of failing a whole SQL chunk.
    card = client.get(base + "/products").json()["items"][0]
    client.delete(base + "/products/" + card["id"])
    second = client.post(base + "/supplier-imports", data={"supplier_name": "Audit Supplier"}, files={"file": ("audit.csv", source)}).json()
    preview = client.post(base + "/supplier-imports/" + second["id"] + "/preview", json={"mapping": second["mapping"], "mode": "upsert"}).json()
    assert preview["summary"]["error"] == 1
    manager = member(pcm, "manager")
    source = b"sku;name;price\nREVOKED-IMPORT;Never created;12\n"
    uploaded = client.post(base + "/supplier-imports", data={"supplier_name": "Revoked Supplier"}, files={"file": ("revoked.csv", source)}).json()
    job = client.post(base + "/supplier-imports/" + uploaded["id"] + "/preview", json={"mapping": uploaded["mapping"]}).json()
    assert client.post(base + "/supplier-imports/" + job["id"] + "/start", json={"revision": job["revision"], "request_key": "revoked-import-request-key"}).status_code == 200
    with factory() as db:
        entry = db.scalar(select(Membership).where(Membership.workspace_id == identity["workspaces"][0]["id"], Membership.user_id == manager["user"]["id"]))
        entry.role = "worker"
        db.commit()
    supplier_queue.process_one()
    with factory() as db:
        from app.models.supplier_import import SupplierImport
        assert db.get(SupplierImport, job["id"]).status == "failed"
        assert not db.scalar(select(Card.id).where(Card.sku == "REVOKED-IMPORT"))


def test_cross_workspace_history_and_team_are_private(pcm):
    client, factory, _, base = pcm
    client.post(base + "/products", json=product())
    client.post("/api/v1/auth/logout")
    register_user(client, factory, "outsider@example.com")
    for path in ("/team", "/trash", "/audit-logs"):
        assert client.get(base + path).status_code == 404
