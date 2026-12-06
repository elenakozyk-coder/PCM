from app.models.beta import BetaAccessRequest
from app.models.saas import User
from sqlalchemy import select

from test_saas import environment


def test_beta_status_verify_request_and_founder_dashboard(environment, monkeypatch):
    client, factory = environment

    status = client.get("/beta/status")
    assert status.status_code == 200
    assert status.json()["release_name"] == "PCM Early Access"
    assert status.json()["max_seats"] == 7
    assert status.json()["available_seats"] == 7

    assert client.post("/beta/verify-code", json={"code": "bad"}).status_code == 401
    verified = client.post("/beta/verify-code", json={"code": "PCM-BETA-2026"})
    assert verified.status_code == 200
    assert verified.json()["valid"] is True

    requested = client.post("/beta/request-access", json={
        "full_name": "Тест Тестер",
        "contact": "beta@example.com",
        "comment": "Хочу тестувати PCM",
        "type": "direct_request",
    })
    assert requested.status_code == 200

    registered = client.post("/api/auth/register", json={
        "email": "illakozyk2014@gmail.com",
        "password": "PCMtest!123456",
        "confirm_password": "PCMtest!123456",
        "full_name": "Валера",
        "company_name": "PCM",
        "account_type": "FOP",
        "workspace_name": "PCM Founder",
        "accepted_terms": True,
        "invite_code": "PCM-BETA-2026",
    })
    assert registered.status_code == 201, registered.text
    assert registered.json()["user"]["is_founder"] is True
    assert registered.json()["user"]["full_name"] == "Ілля Козук"

    dashboard = client.get("/api/v1/beta/admin/dashboard")
    assert dashboard.status_code == 200
    assert len(dashboard.json()["items"]) >= 1

    with factory() as db:
        founder = db.scalar(select(User).where(User.email == "illakozyk2014@gmail.com"))
        assert founder.is_founder is True
        assert db.scalar(select(BetaAccessRequest).where(BetaAccessRequest.contact == "beta@example.com")) is not None


def test_registered_account_delete_is_deactivated(environment):
    client, _ = environment
    registered = client.post("/api/auth/register", json={
        "email": "delete-me@example.com",
        "password": "PCMtest!123456",
        "confirm_password": "PCMtest!123456",
        "full_name": "Delete Me",
        "company_name": "PCM",
        "account_type": "FOP",
        "workspace_name": "Delete Workspace",
        "accepted_terms": True,
    })
    assert registered.status_code == 201, registered.text

    deleted = client.delete("/api/auth/account")
    assert deleted.status_code == 200
    assert deleted.json()["status"] == "deleted"
