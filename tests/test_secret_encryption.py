import base64
import hashlib
from concurrent.futures import ThreadPoolExecutor

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pydantic import SecretStr
import pytest
from sqlalchemy import select

from app.config import settings
from app.models.saas import Connection, Workspace
from app.services.secret_cipher import PREFIX, SecretCipher, encryption_key, local_key, parse_key
from app.services.secret_rotation import rotate
from app.services.security import cipher, signing_key
from test_saas import environment, register_user


def legacy_key():
    return base64.urlsafe_b64encode(hashlib.sha256(signing_key().encode()).digest())


def test_authenticated_256_bit_envelopes_use_unique_nonces_and_reject_tampering():
    key = AESGCM.generate_key(bit_length=256)
    encryption = SecretCipher(key, Fernet.generate_key())
    one, two = encryption.encrypt(b"private-value"), encryption.encrypt(b"private-value")
    assert one.startswith(PREFIX) and one != two
    assert encryption.decrypt(one) == encryption.decrypt(two) == b"private-value"
    decoded = bytearray(base64.urlsafe_b64decode(one[len(PREFIX):]))
    decoded[-1] ^= 1
    for invalid in (PREFIX + base64.urlsafe_b64encode(decoded), PREFIX + b"invalid", PREFIX + b"", b"not-a-token"):
        with pytest.raises(InvalidToken): encryption.decrypt(invalid)
    with pytest.raises(InvalidToken): SecretCipher(AESGCM.generate_key(bit_length=256), Fernet.generate_key()).decrypt(one)


def test_separate_key_survives_jwt_rotation_but_legacy_remains_readable(monkeypatch):
    old = Fernet(legacy_key()).encrypt(b"legacy")
    assert cipher().decrypt(old) == b"legacy"
    configured = base64.urlsafe_b64encode(AESGCM.generate_key(bit_length=256)).decode()
    monkeypatch.setattr(settings, "encryption_key", SecretStr(configured))
    current = cipher().encrypt(b"current")
    assert cipher().decrypt(current) == b"current"
    monkeypatch.setattr("app.services.security.signing_key", lambda: "a-completely-different-jwt-signing-secret")
    assert cipher().decrypt(current) == b"current"
    with pytest.raises(InvalidToken): cipher().decrypt(old)


def test_configuration_is_strict_and_local_key_creation_is_shared(tmp_path, monkeypatch):
    path = tmp_path / "keys" / "encryption.secret"
    with ThreadPoolExecutor(max_workers=8) as pool:
        keys = list(pool.map(lambda _: local_key(path), range(16)))
    assert len(set(keys)) == 1 and len(keys[0]) == 32
    assert parse_key(path.read_text()) == keys[0]
    for invalid in ("", "bad!", base64.urlsafe_b64encode(b"too-short").decode(), "секрет"):
        with pytest.raises(RuntimeError, match="ENCRYPTION_KEY"): parse_key(invalid)
    monkeypatch.setattr(settings, "environment", "production")
    monkeypatch.setattr(settings, "encryption_key", SecretStr(""))
    with pytest.raises(RuntimeError, match="ENCRYPTION_KEY"): encryption_key()


def test_upgrade_is_read_only_by_default_and_rolls_back_all_on_corruption(environment):
    client, factory = environment
    identity = register_user(client, factory)
    wid = identity["workspaces"][0]["id"]
    original = Fernet(legacy_key()).encrypt(b"token").decode()
    with factory() as db:
        db.get(Workspace, wid).prom_api_token_encrypted = original
        db.add(Connection(workspace_id=wid, destination="shopify", secret=original))
        db.commit()
        assert rotate(db) == {"checked": 2, "current": 0, "legacy": 2, "rotated": 0}
        assert db.get(Workspace, wid).prom_api_token_encrypted == original
        connection = db.scalar(select(Connection).where(Connection.workspace_id == wid))
        connection.secret = "corrupted"
        db.commit()
        with pytest.raises(RuntimeError, match="no credentials were changed"): rotate(db, apply=True)
        assert db.get(Workspace, wid).prom_api_token_encrypted == original
        db.refresh(connection)
        connection.secret = original
        db.commit()
        assert rotate(db, apply=True)["rotated"] == 2
        assert cipher().decrypt(db.get(Workspace, wid).prom_api_token_encrypted.encode()) == b"token"
        assert rotate(db)["current"] == 2
