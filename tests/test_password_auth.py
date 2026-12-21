from datetime import datetime, timedelta, timezone
import json

import jwt
import pytest
from sqlalchemy import select

from app.models.saas import Card, LoginSession, Membership, User, Workspace
from app.services.passwords import verify_password
from app.services.security import signing_key
from test_saas import environment, product, register_user

PASSWORD = " Test-password-2026! "


def registration(**changes):
    return {"email": "owner@example.com", "password": PASSWORD, "confirm_password": PASSWORD,
            "full_name": "Ірина Коваленко", "account_type": "Company", "workspace_name": "Моя компанія", **changes}


def test_real_registration_is_active_atomic_and_does_not_send_email(environment, monkeypatch):
    client, factory = environment
    def no_email(*args):
        raise AssertionError("Password registration must not call the email provider")
    monkeypatch.setattr("app.routers.auth.send_otp", no_email)
    response = client.post("/api/auth/register", json=registration(email="Owner@EXAMPLE.COM"))
    assert response.status_code == 201, response.text
    data = response.json()
    user_id = data["user"]["id"]
    workspace_id = data["user"]["workspace_id"]
    assert data["user"]["email"] == "owner@example.com"
    assert data["user"]["full_name"] == "Ірина Коваленко" and data["user"]["account_type"] == "Company"
    assert data["user"]["is_active"] is True and data["user"]["is_guest"] is False
    assert data["user"]["expires_at"] is None and data["workspaces"][0]["id"] == workspace_id
    assert "password" not in response.text and PASSWORD not in response.text
    cookie = response.headers["set-cookie"]
    assert "HttpOnly" in cookie and "SameSite=lax" in cookie and "Path=/" in cookie
    assert response.headers["cache-control"] == "no-store"
    claims = jwt.decode(data["access_token"], signing_key(), algorithms=["HS256"], issuer="sku-prim", audience="sku-prim-api")
    assert claims["sub"] == user_id and claims["exp"] > claims["iat"]
    with factory() as db:
        user = db.get(User, user_id)
        assert user.hashed_password.startswith("$2b$12$") and user.hashed_password != PASSWORD
        assert verify_password(PASSWORD, user.hashed_password)
        assert not verify_password(PASSWORD.strip(), user.hashed_password)
        assert db.get(Workspace, workspace_id).owner_id == user_id
        assert db.scalar(select(Membership).where(Membership.workspace_id == workspace_id, Membership.user_id == user_id))
        assert db.get(LoginSession, claims["sid"]).user_id == user_id
    client.cookies.clear()
    assert client.get("/api/auth/me").status_code == 401
    me = client.get("/api/auth/me", headers={"Authorization": "Bearer " + data["access_token"]})
    assert me.status_code == 200 and me.json()["user"]["id"] == user_id


def test_logout_login_and_reload_keep_the_same_real_workspace_and_products(environment):
    client, _ = environment
    created = client.post("/api/auth/register", json=registration()).json()
    base = "/api/v1/workspaces/" + created["user"]["workspace_id"]
    # Knowledge Library is independent from email verification.
    assert client.get(base + "/products").status_code == 403
    assert client.post("/api/v1/auth/onboarding/complete").status_code == 200
    card = client.post(base + "/products", json=product()).json()
    old_token = created["access_token"]
    assert client.post("/api/auth/logout").status_code == 200
    assert client.get(base + "/products", headers={"Authorization": "Bearer " + old_token}).status_code == 401
    assert client.post("/api/auth/login", json={"email": "OWNER@example.com", "password": PASSWORD.strip()}).status_code == 401
    response = client.post("/api/auth/login", json={"email": "OWNER@example.com", "password": PASSWORD})
    assert response.status_code == 200
    assert response.json()["user"]["id"] == created["user"]["id"]
    assert response.json()["access_token"] != old_token
    assert client.get(base + "/products").json()["items"][0]["id"] == card["id"]
    assert client.get("/api/v1/auth/me").json()["access_token"] == response.json()["access_token"]
    assert client.put(base + "/prom/connection", json={"prom_api_token": "synthetic-test-token"}).status_code == 200


def test_duplicate_email_cannot_replace_credentials_or_claim_a_legacy_account(environment):
    client, factory = environment
    created = client.post("/api/auth/register", json=registration()).json()
    assert client.post("/api/auth/register", json=registration(email="OWNER@example.com")).status_code == 409
    with factory() as db:
        assert len(list(db.scalars(select(User)))) == 1
        assert len(list(db.scalars(select(Workspace)))) == 1
    client.post("/api/auth/logout")
    legacy = register_user(client, factory, "legacy@example.com")
    assert client.post("/api/auth/register", json=registration(email="legacy@example.com")).status_code == 409
    assert client.post("/api/auth/login", json={"email": "legacy@example.com", "password": PASSWORD}).status_code == 401
    with factory() as db:
        assert db.get(User, legacy["user"]["id"]).hashed_password is None
        assert db.get(User, created["user"]["id"]).full_name == "Ірина Коваленко"


def test_registered_accounts_have_separate_workspaces_and_cannot_access_each_others_data(environment):
    client, _ = environment
    first = client.post("/api/auth/register", json=registration()).json()
    first_base = "/api/v1/workspaces/" + first["user"]["workspace_id"]
    client.post("/api/v1/auth/onboarding/complete")
    assert client.post(first_base + "/products", json=product()).status_code == 200
    client.post("/api/auth/logout")
    second = client.post("/api/auth/register", json=registration(email="second@example.com", account_type="FOP")).json()
    second_base = "/api/v1/workspaces/" + second["user"]["workspace_id"]
    client.post("/api/v1/auth/onboarding/complete")
    assert first["user"]["workspace_id"] != second["user"]["workspace_id"]
    assert client.get(first_base + "/products").status_code == 404
    assert client.get(second_base + "/products").json()["items"] == []
    assert client.post(second_base + "/products", json=product()).status_code == 200


@pytest.mark.parametrize("changes", [
    {"password": "short", "confirm_password": "short"},
    {"password": "x" * 73, "confirm_password": "x" * 73},
    {"password": "Я" * 37, "confirm_password": "Я" * 37},
    {"password": "bad\x00password", "confirm_password": "bad\x00password"},
    {"password": " " * 10, "confirm_password": " " * 10},
    {"confirm_password": "Different-password!"},
    {"confirm_password": "bad\ud800password"},
    {"account_type": "admin"}, {"full_name": "  "}, {"email": "not-an-email"},
    {"is_active": True}, {"workspace_id": "other-users-workspace"},
])
def test_invalid_registration_is_rejected_without_leaking_secrets(environment, changes):
    client, factory = environment
    # Send escaped JSON explicitly: httpx 0.28 correctly refuses to encode a
    # lone Unicode surrogate as raw UTF-8 before the request reaches FastAPI.
    response = client.post("/api/auth/register", content=json.dumps(registration(**changes), ensure_ascii=True).encode("ascii"), headers={"Content-Type": "application/json"})
    assert response.status_code == 422
    assert response.json()["status"] == "error" and PASSWORD not in response.text
    with factory() as db:
        assert db.scalar(select(User.id)) is None and db.scalar(select(Workspace.id)) is None


def test_inactive_users_and_invalid_tokens_cannot_access_private_routes(environment):
    client, factory = environment
    created = client.post("/api/auth/register", json=registration()).json()
    token = created["access_token"]
    with factory() as db:
        db.get(User, created["user"]["id"]).is_active = False
        db.commit()
    assert client.get("/api/auth/me").status_code == 401
    inactive = client.post("/api/auth/login", json={"email": "owner@example.com", "password": PASSWORD})
    unknown = client.post("/api/auth/login", json={"email": "unknown@example.com", "password": PASSWORD})
    assert inactive.status_code == unknown.status_code == 401 and inactive.json() == unknown.json()
    with factory() as db:
        db.get(User, created["user"]["id"]).is_active = True
        db.commit()
    claims = jwt.decode(token, signing_key(), algorithms=["HS256"], audience="sku-prim-api", issuer="sku-prim")
    invalid_claims = [
        {**claims, "exp": datetime.now(timezone.utc) - timedelta(seconds=5)},
        {**claims, "aud": "other-service"}, {**claims, "iss": "other-issuer"},
        {key: value for key, value in claims.items() if key != "exp"}, {**claims, "sid": ["invalid"]},
    ]
    for payload in invalid_claims:
        bad_token = jwt.encode(payload, signing_key(), algorithm="HS256")
        assert client.get("/api/auth/me", headers={"Authorization": "Bearer " + bad_token}).status_code == 401
    assert client.get("/api/auth/me", headers={"Authorization": "Bearer invalid.jwt.token"}).status_code == 401
    assert client.get("/api/auth/me").status_code == 200


def test_login_rate_limits_and_origin_protection_cover_new_routes(environment):
    client, _ = environment
    denied = client.post("/api/auth/register", json=registration(), headers={"Origin": "https://attacker.example"})
    assert denied.status_code == 403
    for _ in range(4):
        response = client.post("/api/auth/login", json={"email": "missing@example.com", "password": PASSWORD})
        assert response.status_code == 401
    lock = client.post("/api/auth/login", json={"email": "missing@example.com", "password": PASSWORD})
    assert lock.status_code == 429 and lock.json()["locked_until"]
    assert client.post("/api/auth/login", json={"email": "missing@example.com", "password": PASSWORD}).json()["locked_until"] == lock.json()["locked_until"]


def test_migration_preserves_legacy_users_memberships_and_catalog(tmp_path, monkeypatch):
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, inspect, text
    from app.config import PROJECT_ROOT, settings
    path = tmp_path / "legacy-auth.db"
    monkeypatch.setattr(settings, "database_url", "sqlite:///" + path.as_posix())
    config = Config(str(PROJECT_ROOT / "alembic.ini"))
    command.upgrade(config, "20261017_02")
    engine = create_engine(settings.database_url)
    with engine.begin() as db:
        db.execute(text("INSERT INTO saas_users (id,email,name,is_guest,onboarded,created_at) VALUES ('u','legacy@example.com','Legacy Owner',0,1,CURRENT_TIMESTAMP)"))
        db.execute(text("INSERT INTO saas_workspaces (id,name,account_type,plan,mcp_enabled,product_count,owner_id,created_at) VALUES ('w','Original','Company','LITE',0,0,'u',CURRENT_TIMESTAMP)"))
        db.execute(text("INSERT INTO saas_memberships (id,workspace_id,user_id,role) VALUES ('m','w','u','owner')"))
        db.execute(text("INSERT INTO saas_sessions (id,user_id,expires_at,revoked) VALUES ('s','u','2099-01-01',0)"))
        db.execute(text("""INSERT INTO saas_cards
            (id,workspace_id,sku,barcode,title,description,category,currency,attributes,image_urls,status,notes,version,created_at)
            VALUES ('card','w','KEEP-SKU','','Original product','Description','','UAH','{}','[]','draft','',1,CURRENT_TIMESTAMP)"""))
    command.upgrade(config, "head")
    command.upgrade(config, "head")
    with engine.connect() as db:
        row = db.execute(text("SELECT full_name,workspace_id,account_type,is_active,hashed_password FROM saas_users WHERE id='u'")).one()
        assert tuple(row) == ("Legacy Owner", "w", "Company", 1, None)
        assert db.execute(text("SELECT user_id FROM saas_memberships WHERE workspace_id='w'")).scalar_one() == "u"
        assert db.execute(text("SELECT user_id FROM saas_sessions WHERE id='s'")).scalar_one() == "u"
        assert db.execute(text("SELECT sku FROM saas_cards WHERE workspace_id='w'")).scalar_one() == "KEEP-SKU"
        assert any(fk["constrained_columns"] == ["workspace_id"] for fk in inspect(db).get_foreign_keys("saas_users"))
        assert not db.execute(text("PRAGMA foreign_key_check")).all()
    command.downgrade(config, "20261017_02")
    with engine.connect() as db:
        assert db.execute(text("SELECT name FROM saas_users WHERE id='u'")).scalar_one() == "Legacy Owner"
    command.upgrade(config, "head")
    engine.dispose()
