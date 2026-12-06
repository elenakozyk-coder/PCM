from sqlalchemy import select

from app.models.saas import Card, Membership
from test_saas import environment, login, product


def catalog(client):
    identity = login(client)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    cards = [client.post(base + "/products", json=product("REVIEW-" + str(n))).json() for n in range(2)]
    return identity, base, cards


def test_stale_review_is_atomic_and_success_returns_committed_versions(environment):
    client, factory = environment
    identity, base, cards = catalog(client)
    edited = client.put(base + "/products/" + cards[1]["id"], json={**product(cards[1]["sku"], title="Змінено іншим менеджером"), "version": cards[1]["version"]}).json()
    selection = {"card_ids": [card["id"] for card in cards], "versions": {card["id"]:card["version"] for card in cards}}
    assert client.post(base + "/products/review", json=selection).status_code == 409
    with factory() as db:
        assert db.get(Card, cards[0]["id"]).status == "draft"
        assert db.get(Card, cards[0]["id"]).version == 1
    selection["versions"][edited["id"]] = edited["version"]
    response = client.post(base + "/products/review", json=selection)
    assert response.status_code == 200, response.text
    assert response.json()["versions"] == {cards[0]["id"]:2, cards[1]["id"]:3}
    selection["versions"] = response.json()["versions"]
    assert client.post(base + "/products/review", json=selection).json() == response.json()


def test_review_requires_complete_strict_versions_and_review_permission(environment):
    client, factory = environment
    identity, base, cards = catalog(client)
    cid = cards[0]["id"]
    for versions in ({}, {cid:True}, {cid:0}, {cid:"1"}, {"foreign":1}):
        assert client.post(base + "/products/review", json={"card_ids":[cid], "versions":versions}).status_code == 422
    with factory() as db:
        membership = db.scalar(select(Membership).where(Membership.workspace_id == identity["workspaces"][0]["id"]))
        membership.role = "worker"
        db.commit()
    assert client.post(base + "/products/review", json={"card_ids":[cid], "versions":{cid:1}}).status_code == 403


def test_review_never_confirms_a_foreign_tenant_card(environment):
    client, factory = environment
    identity, base, cards = catalog(client)
    other = login(client)
    other_base = "/api/v1/workspaces/" + other["workspaces"][0]["id"]
    cid = cards[0]["id"]
    assert client.post(other_base + "/products/review", json={"card_ids":[cid], "versions":{cid:1}}).status_code == 404
