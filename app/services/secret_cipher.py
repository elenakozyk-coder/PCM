"""Versioned AES-256-GCM envelopes, with a read-only legacy Fernet decoder."""
import base64
import binascii
from functools import lru_cache
import os
from pathlib import Path
import time

from cryptography.exceptions import InvalidTag
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.config import PROJECT_ROOT, settings

PREFIX = b"pcm:aes256gcm:v1:"
AAD = b"PCM workspace secrets / AES-256-GCM / v1"


def parse_key(value: str) -> bytes:
    try:
        key = base64.b64decode(value.encode("ascii"), altchars=b"-_", validate=True)
    except (ValueError, UnicodeError, binascii.Error):
        raise RuntimeError("ENCRYPTION_KEY must be a base64-encoded 32-byte key") from None
    if len(key) != 32:
        raise RuntimeError("ENCRYPTION_KEY must be a base64-encoded 32-byte key")
    return key


@lru_cache(maxsize=4)
def local_key(path: Path) -> bytes:
    path.parent.mkdir(parents=True, exist_ok=True)
    encoded = base64.urlsafe_b64encode(AESGCM.generate_key(bit_length=256))
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        pass
    else:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
    # A second local worker can observe the file between create and write.
    for _ in range(100):
        value = path.read_text(encoding="ascii").strip()
        if value:
            return parse_key(value)
        time.sleep(0.01)
    raise RuntimeError("Local encryption key initialization did not complete")


def encryption_key() -> bytes:
    configured = settings.encryption_key.get_secret_value()
    if configured:
        return parse_key(configured)
    if settings.environment != "local":
        raise RuntimeError("ENCRYPTION_KEY is required outside local mode")
    return local_key(PROJECT_ROOT / ".runtime" / "encryption.secret")


class SecretCipher:
    def __init__(self, key: bytes, legacy_key: bytes):
        if len(key) != 32:
            raise ValueError("AES-256 requires 32 bytes")
        self._aes = AESGCM(key)
        self._legacy = Fernet(legacy_key)

    def encrypt(self, value: bytes) -> bytes:
        nonce = os.urandom(12)
        ciphertext = self._aes.encrypt(nonce, value, AAD)
        return PREFIX + base64.urlsafe_b64encode(nonce + ciphertext)

    def decrypt(self, value: bytes) -> bytes:
        if not value.startswith(PREFIX):
            # Existing tokens remain readable; new writes never use Fernet.
            return self._legacy.decrypt(value)
        try:
            raw = base64.b64decode(value[len(PREFIX):], altchars=b"-_", validate=True)
            if len(raw) < 28:
                raise InvalidToken()
            return self._aes.decrypt(raw[:12], raw[12:], AAD)
        except (InvalidTag, ValueError, binascii.Error):
            raise InvalidToken() from None
