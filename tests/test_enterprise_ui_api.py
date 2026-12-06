from sqlalchemy import select

from app.models.saas import Card, Connection, Membership, User
from app.services.product_lifecycle import audit_context
from app.services.security import cipher
from test_saas import environment, login, product, register_user


def test_filters_cover_all_pages_and_keep_tenant_and_trash_boundaries(environment):
    client, factory = environment
    identity = login(client)
    workspace_id = identity["workspaces"][0]["id"]
    base = f"/api/v1/workspaces/{workspace_id}"
    with factory() as db:
        user = db.get(User, identity["user"]["id"])
        for source, category, count in [("api", "Одяг", 53), ("prom_import", "Телефони", 2), ("supplier_import", "Велосипеди", 1)]:
            audit_context(db, user, source=source)
            for number in range(count):
                db.add(Card(workspace_id=workspace_id, **product(f"{source}-{number}", category=category)))
            db.flush()
        audit_context(db, user, source="api")
        db.add(Card(workspace_id=workspace_id, **product("literal", category="%_")))
        db.commit()
    page = client.get(base + "/products", params={"source": "manual", "offset": 50, "limit": 10}).json()
    assert page["total"] == 54 and len(page["items"]) == 4
    assert {item["origin"] for item in page["items"]} == {"manual"}
    filtered = client.get(base + "/products", params={"source": "prom", "category": "Телефони"}).json()
    assert filtered["total"] == 2
    assert filtered["summary"]["total"] == 57
    assert set(filtered["summary"]["categories"]) == {"Одяг", "Телефони", "Велосипеди", "%_"}
    card = filtered["items"][0]
    assert client.delete(base + "/products/" + card["id"]).status_code == 200
    assert client.get(base + "/products?source=prom").json()["total"] == 1
    assert client.get(base + "/products?source=not-a-platform").status_code == 422
    assert client.get(base + "/products", params={"category": "%_"}).json()["total"] == 1
    assert client.get(base + "/products", params={"q": "%"}).json()["total"] == 0
    second = login(client)
    assert second["user"]["id"] != identity["user"]["id"]
    assert client.get(base + "/products?source=prom").status_code == 404


def test_integration_keys_are_encrypted_owner_only_and_not_returned(environment):
    client, factory = environment
    identity = register_user(client, factory)
    workspace_id = identity["workspaces"][0]["id"]
    base = f"/api/v1/workspaces/{workspace_id}/integration-credentials"
    for platform in ("rozetka", "shopify", "api_router"):
        token = "private-ui-test-" + platform
        response = client.put(base, json={"platform": platform, "token": token})
        assert response.status_code == 200, response.text
        assert response.json() == {"platform": platform, "configured": True, "verified": False}
        assert token not in client.get(base).text
        with factory() as db:
            stored = db.scalar(select(Connection).where(Connection.workspace_id == workspace_id, Connection.destination == platform))
            assert stored.secret != token
            assert cipher().decrypt(stored.secret.encode()).decode() == token
    assert client.put(base, json={"platform": "prom", "token": "test"}).status_code == 422
    for token in ("", "  ", "bad\r\nheader", "bad key"):
        assert client.put(base, json={"platform": "shopify", "token": token}).status_code == 422
    with factory() as db:
        # The real RBAC still applies even when the browser simulator says Owner.
        owner = db.scalar(select(Membership).where(Membership.workspace_id == workspace_id))
        owner.role = "manager"
        db.commit()
    assert client.put(base, json={"platform": "rozetka", "token": "cannot-write"}).status_code == 403
    assert client.get(base).status_code == 200


def test_guest_cannot_save_keys(environment):
    client, factory = environment
    identity = login(client)
    base = f'/api/v1/workspaces/{identity["workspaces"][0]["id"]}/integration-credentials'
    assert client.put(base, json={"platform": "shopify", "token": "test"}).status_code == 403
