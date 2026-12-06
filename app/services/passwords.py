"""Passlib BCrypt with a per-password salt and no silent truncation."""
from functools import lru_cache
import secrets

from passlib.context import CryptContext

try:
    import zxcvbn
    HAS_ZXCVBN = True
except ImportError:
    HAS_ZXCVBN = False

password_context = CryptContext(schemes=["bcrypt"], deprecated="auto", bcrypt__rounds=12, bcrypt__truncate_error=True)


def hash_password(password: str) -> str:
    return password_context.hash(password)


@lru_cache(maxsize=1)
def dummy_password_hash() -> str:
    # Unknown accounts still perform BCrypt verification to reduce timing leaks.
    return hash_password(secrets.token_urlsafe(32))


def verify_password(password: str, hashed_password: str | None) -> bool:
    target = hashed_password or dummy_password_hash()
    try:
        valid = password_context.verify(password, target)
    except (ValueError, TypeError):
        return False
    return bool(hashed_password and valid)


def password_strength(password: str) -> dict:
    """Return password strength analysis using zxcvbn."""
    if not HAS_ZXCVBN:
        # Fallback: basic checks
        score = 0
        if len(password) >= 8:
            score += 1
        if any(c.isdigit() for c in password):
            score += 1
        if any(c.isupper() for c in password):
            score += 1
        if any(c in "!@#$%^&*()_+-=[]{}|;:,.<>?" for c in password):
            score += 1
        return {
            "score": min(score, 4),
            "feedback": ["Use a longer password with mixed case, numbers, and symbols"] if score < 3 else [],
            "crack_time": "unknown",
        }
    
    result = zxcvbn.zxcvbn(password)
    return {
        "score": result["score"],
        "feedback": result["feedback"]["warning"] + result["feedback"]["suggestions"],
        "crack_time": result["crack_times_display"]["offline_slow_hashing_1e4_per_second"],
    }


def validate_password_strength(password: str, min_score: int = 2) -> tuple[bool, str | None]:
    """Validate password meets minimum strength requirement."""
    result = password_strength(password)
    if result["score"] < min_score:
        feedback = result["feedback"][0] if result["feedback"] else "Додайте цифри, символи, великі літери"
        return False, f"Пароль занадто слабкий. {feedback}"
    return True, None
