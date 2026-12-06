from app.models.beta import BetaInviteCode
from app.models.saas import Card, User
from sqlalchemy import select

from test_saas import environment


def test_closed_beta_full_invite_registration_and_workspace_isolation(environment):
    client, factory = environment

    status = client.get("/beta/status")
    assert status.status_code == 200
    assert status.json()["max_seats"] == 7

    owner = client.post("/api/auth/register", json={
        "email": "illakozyk2014@gmail.com",
        "password": "PCMtest!123456",
        "confirm_password": "PCMtest!123456",
        "full_name": "Owner",
        "company_name": "PCM",
        "account_type": "FOP",
        "workspace_name": "PCM Founder",
        "accepted_terms": True,
    })
    assert owner.status_code == 201, owner.text

    generated = client.post("/api/v1/beta/invites/generate", json={"note": "E2E tester"})
    assert generated.status_code == 200, generated.text
    invite_code = generated.json()["code"]

    verified = client.post("/api/v1/beta/verify-code", json={"code": invite_code})
    assert verified.status_code == 200

    client.post("/api/v1/auth/logout")
    tester_email = "beta-tester@example.com"
    registered = client.post("/api/auth/register", json={
        "email": tester_email,
        "password": "PCMtest!123456",
        "confirm_password": "PCMtest!123456",
        "full_name": "Beta Tester",
        "company_name": "Tester Store",
        "account_type": "FOP",
        "workspace_name": "Tester Shop",
        "accepted_terms": True,
        "invite_code": invite_code,
    })
    assert registered.status_code == 201, registered.text

    dev_code = registered.json().get("dev_verification_code")
    assert dev_code
    verified_email = client.post("/api/v1/auth/verify-email", json={
        "email": tester_email,
        "code": dev_code,
    })
    assert verified_email.status_code == 200, verified_email.text
    assert client.post("/api/v1/beta/onboarding", json={"answers": {"q1": "a"}}).status_code == 200

    workspace_id = verified_email.json()["workspaces"][0]["id"]
    product = client.post(f"/api/v1/workspaces/{workspace_id}/products", json={
        "sku": "E2E-PRIVATE-1",
        "barcode": "4820000000001",
        "title": "Private beta product",
        "description": "Tenant isolation test",
        "price": "10.00",
        "currency": "UAH",
        "height_cm": "10",
        "width_cm": "10",
        "length_cm": "10",
        "weight_kg": "1",
        "notes": "",
    })
    assert product.status_code == 200, product.text

    client.post("/api/v1/auth/logout")
    second = client.post("/api/auth/register", json={
        "email": "second-tester@example.com",
        "password": "PCMtest!123456",
        "confirm_password": "PCMtest!123456",
        "full_name": "Second Tester",
        "company_name": "Second Store",
        "account_type": "FOP",
        "workspace_name": "Second Shop",
        "accepted_terms": True,
        "invite_code": invite_code,
    })
    assert second.status_code in (403, 409)

    used_code = client.post("/api/v1/beta/verify-code", json={"code": invite_code})
    assert used_code.status_code == 409

    owner_login = client.post("/api/v1/auth/login", json={
        "email": "illakozyk2014@gmail.com",
        "password": "PCMtest!123456",
    })
    assert owner_login.status_code == 200, owner_login.text
    second_invite_response = client.post("/api/v1/beta/invites/generate", json={"note": "Second tester"})
    assert second_invite_response.status_code == 200
    second_invite = second_invite_response.json()["code"]
    client.post("/api/v1/auth/logout")

    second = client.post("/api/auth/register", json={
        "email": "second-tester@example.com",
        "password": "PCMtest!123456",
        "confirm_password": "PCMtest!123456",
        "full_name": "Second Tester",
        "company_name": "Second Store",
        "account_type": "FOP",
        "workspace_name": "Second Shop",
        "accepted_terms": True,
        "invite_code": second_invite,
    })
    assert second.status_code == 201, second.text
    second_verified = client.post("/api/v1/auth/verify-email", json={
        "email": "second-tester@example.com",
        "code": second.json()["dev_verification_code"],
    })
    assert second_verified.status_code == 200
    assert client.post("/api/v1/beta/onboarding", json={"answers": {"q1": "isolation"}}).status_code == 200
    second_workspace = second_verified.json()["workspaces"][0]["id"]
    other_products = client.get(f"/api/v1/workspaces/{second_workspace}/products")
    assert other_products.status_code == 200
    assert all(row["sku"] != "E2E-PRIVATE-1" for row in other_products.json()["items"])

    occupied = client.get("/api/v1/beta/status")
    assert occupied.status_code == 200
    assert occupied.json()["occupied_seats"] >= 1

    with factory() as db:
        invite = db.scalar(select(BetaInviteCode).where(BetaInviteCode.code == invite_code))
        assert invite is not None
        assert invite.status == "used"
        assert invite.used_by_email == tester_email
