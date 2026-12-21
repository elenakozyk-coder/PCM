import base64
import hashlib
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import func, select

from app.config import settings
from app.models.beta import BetaInviteCode
from app.models.saas import AuthChallenge, User, Workspace
from app.services.security import digest
from test_saas import environment


PASSWORD = "PCMgoogle!123456"
CALLBACK = "/api/v1/auth/google/callback"


@pytest.fixture
def google(environment, monkeypatch):
    client, factory = environment
    monkeypatch.setattr(settings, "google_oauth_client_id", "test-client-id")
    monkeypatch.setattr(settings, "google_oauth_client_secret", SecretStr("test-secret"))
    claims = {"sub": "google-subject", "email": "google-owner@gmail.com", "email_verified": True, "name": "Google owner"}
    exchanges = []

    def exchange(request):
        assert str(request.url) == "https://oauth2.googleapis.com/token"
        exchanges.append(parse_qs(request.content.decode()))
        return httpx.Response(200, json={"id_token": "signed-test-token"})

    def verify(token, request, audience, clock_skew_in_seconds):
        assert token == "signed-test-token" and audience == "test-client-id"
        assert clock_skew_in_seconds == 60
        return claims.copy()

    real_client = httpx.AsyncClient
    monkeypatch.setattr("app.routers.auth.httpx.AsyncClient", lambda **kwargs: real_client(transport=httpx.MockTransport(exchange)))
    monkeypatch.setattr("google.oauth2.id_token.verify_oauth2_token", verify)
    return client, factory, claims, exchanges


def start(client, claims, payload=None, path="/api/v1/auth/google/start"):
    response = client.post(path, json=payload or {})
    assert response.status_code == 200, response.text
    query = {key: value[0] for key, value in parse_qs(urlparse(response.json()["url"]).query).items()}
    claims["nonce"] = query["nonce"]
    assert query["redirect_uri"] == settings.public_url.rstrip("/") + CALLBACK
    assert query["scope"] == "openid email profile"
    assert query["code_challenge_method"] == "S256"
    assert "httponly" in response.headers["set-cookie"].lower()
    return query


def callback(client, query, **changes):
    return client.get(CALLBACK, params={"state": query["state"], "code": "temporary-code", **changes}, follow_redirects=False)


def register_password(client, email):
    result = client.post("/api/auth/register", json={
        "email": email, "password": PASSWORD, "confirm_password": PASSWORD,
        "full_name": "PCM owner", "account_type": "Company", "workspace_name": "Existing workspace",
    })
    assert result.status_code == 201, result.text
    return result.json()


def test_google_requires_configuration_and_the_correct_browser_origin(environment, monkeypatch):
    client, _ = environment
    monkeypatch.setattr(settings, "google_oauth_client_id", "")
    monkeypatch.setattr(settings, "google_oauth_client_secret", SecretStr(""))
    assert client.get("/api/v1/auth/capabilities").json()["google"] is False
    assert client.post("/api/v1/auth/google/start", json={}).status_code == 503
    monkeypatch.setattr(settings, "google_oauth_client_id", "configured-client")
    monkeypatch.setattr(settings, "google_oauth_client_secret", SecretStr("configured-secret"))
    monkeypatch.setattr(settings, "public_url", "http://127.0.0.1:8000")
    monkeypatch.setattr(settings, "cors_origins", ["http://127.0.0.1:5173"])
    assert client.get("/api/v1/auth/capabilities").json()["google"] is True
    assert client.post("/api/v1/auth/google/start", json={}, headers={"Origin": "http://127.0.0.1:5173"}).status_code == 400
    assert client.post("/api/v1/auth/google/start", json={}, headers={"Origin": settings.public_url}).status_code == 200


def test_google_registration_pkce_session_and_repeat_login(google):
    client, factory, claims, exchanges = google
    query = start(client, claims, {"mode": "register", "account_type": "Company", "workspace_name": "Google team"})
    result = callback(client, query)
    assert result.status_code == 303 and result.headers["location"] == "/#/oauth/callback"
    verifier = exchanges[0]["code_verifier"][0]
    expected = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    assert expected == query["code_challenge"]
    assert exchanges[0]["redirect_uri"] == [query["redirect_uri"]]
    first = client.get("/api/auth/me").json()
    assert first["user"]["provider"] == "google" and first["user"]["email_verified"] is True
    assert first["user"]["onboarded"] is False and first["user"]["is_guest"] is False
    assert first["workspaces"][0]["name"] == "Google team"
    assert first["workspaces"][0]["account_type"] == "Company" and first["workspaces"][0]["plan"] == "START"
    with factory() as db:
        assert db.get(AuthChallenge, digest(query["state"])) is None
    assert client.post("/api/v1/auth/logout").status_code == 200
    assert client.get("/api/auth/me").status_code == 401
    assert callback(client, start(client, claims, {"mode": "login"})).status_code == 303
    second = client.get("/api/auth/me").json()
    assert second["user"]["id"] == first["user"]["id"]
    assert second["workspaces"][0]["id"] == first["workspaces"][0]["id"]
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(Workspace)) == 1


def test_google_callback_errors_are_recoverable_and_consumed(google):
    client, factory, claims, exchanges = google
    query = start(client, claims, {"mode": "register"})
    cancelled = callback(client, query, code="", error="access_denied")
    assert cancelled.headers["location"] == "/#/register?google_error=cancelled"
    assert not exchanges
    # Restore the original cookie to exercise server-side replay protection.
    client.cookies.set("pim_oauth_state", query["state"], path="/api/v1/auth/google")
    assert callback(client, query).status_code == 401
    assert not exchanges
    client.cookies.clear()
    query = start(client, claims)
    claims["nonce"] = "wrong-nonce"
    assert callback(client, query).headers["location"] == "/#/register?google_error=verification"
    query = start(client, claims)
    claims["email_verified"] = False
    assert callback(client, query).headers["location"] == "/#/register?google_error=verification"
    claims["email_verified"] = True
    query = start(client, claims, {"mode": "login"})
    assert callback(client, query).headers["location"] == "/#/register?google_error=register_required"
    invalid = client.get(CALLBACK, params={"state": "invalid"}, headers={"Accept": "text/html"}, follow_redirects=False)
    assert invalid.headers["location"] == "/#/login?google_error=state"
    assert client.get("/api/auth/me").status_code == 401
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(User)) == 0


def test_existing_account_requires_explicit_password_confirmation(google):
    client, factory, claims, _ = google
    existing = register_password(client, claims["email"])
    assert client.post("/api/v1/auth/logout").status_code == 200
    result = callback(client, start(client, claims, {"mode": "login"}))
    assert result.headers["location"] == "/#/login?google_error=existing_account"
    assert client.get("/api/auth/me").status_code == 401
    assert client.post("/api/auth/login", json={"email": claims["email"], "password": PASSWORD}).status_code == 200
    link_path = "/api/v1/auth/google/link/start"
    assert client.post(link_path, json={"password": "wrong-password"}).status_code == 403
    query = start(client, claims, {"password": PASSWORD}, link_path)
    assert callback(client, query).headers["location"] == "/#/settings?google_status=linked"
    assert client.post("/api/v1/auth/logout").status_code == 200
    assert callback(client, start(client, claims, {"mode": "login"})).status_code == 303
    identity = client.get("/api/auth/me").json()
    assert identity["user"]["id"] == existing["user"]["id"]
    assert identity["user"]["has_local_credentials"] is True and identity["user"]["provider"] == "google"
    assert identity["workspaces"][0]["id"] == existing["workspaces"][0]["id"]
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(Workspace)) == 1


def test_google_link_checks_both_session_and_email(google):
    client, factory, claims, _ = google
    existing = register_password(client, claims["email"])
    link_path = "/api/v1/auth/google/link/start"
    query = start(client, claims, {"password": PASSWORD}, link_path)
    assert client.post("/api/v1/auth/logout").status_code == 200
    assert client.post("/api/auth/login", json={"email": claims["email"], "password": PASSWORD}).status_code == 200
    assert callback(client, query).headers["location"] == "/#/settings?google_error=link_session"
    query = start(client, claims, {"password": PASSWORD}, link_path)
    claims["email"] = "different@gmail.com"
    assert callback(client, query).headers["location"] == "/#/settings?google_error=link_email"
    with factory() as db:
        assert db.get(User, existing["user"]["id"]).google_sub is None


def test_google_registration_respects_beta_invites_and_deactivation(google, monkeypatch):
    client, factory, claims, _ = google
    # Set the production access requirement on the isolated test application.
    digest("test-signing-key")
    monkeypatch.setattr(settings, "environment", "production")
    monkeypatch.setattr(settings, "test_mode", True)
    query = start(client, claims, {"mode": "register"})
    assert callback(client, query).headers["location"] == "/#/register?google_error=invite"
    invite_code = "GOOGLE-TEST-INVITE"
    with factory() as db:
        db.add(BetaInviteCode(code=invite_code, created_by_email="owner@example.com"))
        db.commit()
    assert callback(client, start(client, claims, {"invite_code": invite_code})).headers["location"] == "/#/oauth/callback"
    with factory() as db:
        invite = db.scalar(select(BetaInviteCode).where(BetaInviteCode.code == invite_code))
        assert invite.status == "used" and invite.used_by_email == claims["email"]
    assert client.delete("/api/auth/account").status_code == 200
    assert callback(client, start(client, claims, {"mode": "login"})).headers["location"] == "/#/login?google_error=inactive"
    claims.update(sub="different-subject", email="second-owner@gmail.com")
    assert callback(client, start(client, claims, {"invite_code": invite_code})).headers["location"] == "/#/register?google_error=invite"
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(User)) == 1
