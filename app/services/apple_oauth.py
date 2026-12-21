"""Apple Sign In with JWT validation (RFC 7519)."""
import jwt
from jwt.algorithms import RSAAlgorithm
import httpx
from datetime import UTC, datetime, timedelta
from app.config import settings

APPLE_JWKS_URL = "https://appleid.apple.com/auth/keys"
_jwks_cache: dict | None = None
_jwks_cache_time: datetime | None = None


async def _get_jwks() -> dict:
    global _jwks_cache, _jwks_cache_time
    now = datetime.now(UTC)
    if _jwks_cache and _jwks_cache_time and (now - _jwks_cache_time) < timedelta(hours=24):
        return _jwks_cache
    async with httpx.AsyncClient(timeout=10) as client:
        resp = await client.get(APPLE_JWKS_URL)
        resp.raise_for_status()
        _jwks_cache = resp.json()
        _jwks_cache_time = now
        return _jwks_cache


async def verify_apple_identity_token(identity_token: str) -> dict:
    """Verify Apple identity token and return claims."""
    if not settings.apple_oauth_client_id:
        raise ValueError("Apple OAuth not configured")
    
    jwks = await _get_jwks()
    header = jwt.get_unverified_header(identity_token)
    kid = header.get("kid")
    if not kid:
        raise ValueError("Token missing kid")
    
    key_data = next((k for k in jwks.get("keys", []) if k.get("kid") == kid), None)
    if not key_data:
        raise ValueError("Key not found in JWKS")
    
    public_key = RSAAlgorithm.from_jwk(key_data)
    
    claims = jwt.decode(
        identity_token,
        public_key,
        algorithms=["RS256"],
        audience=settings.apple_oauth_client_id,
        issuer="https://appleid.apple.com",
        options={"require": ["exp", "iat", "auth_time", "sub", "aud", "iss"]}
    )
    
    if claims.get("email_verified") not in (True, "true"):
        raise ValueError("Email not verified by Apple")
    
    return {
        "sub": claims["sub"],
        "email": claims.get("email", "").lower(),
        "email_verified": claims.get("email_verified", False),
        "name": claims.get("name", {}),
        "nonce": claims.get("nonce"),
        "auth_time": claims.get("auth_time"),
    }


async def verify_apple_authorization_token(code: str) -> dict:
    """Exchange authorization code for tokens and verify identity token (alias for verify_apple_authorization_code)."""
    return await verify_apple_authorization_code(code)


async def verify_apple_authorization_code(code: str) -> dict:
    """Exchange authorization code for tokens and verify identity token."""
    if not settings.apple_oauth_client_id or not settings.apple_oauth_team_id or not settings.apple_oauth_key_id or not settings.apple_oauth_private_key:
        raise ValueError("Apple OAuth not fully configured")
    
    # Create client secret JWT
    now = datetime.now(UTC)
    client_secret = jwt.encode(
        {
            "iss": settings.apple_oauth_team_id,
            "iat": int(now.timestamp()),
            "exp": int((now + timedelta(minutes=5)).timestamp()),
            "aud": "https://appleid.apple.com",
            "sub": settings.apple_oauth_client_id,
        },
        settings.apple_oauth_private_key.get_secret_value(),
        algorithm="ES256",
        headers={"kid": settings.apple_oauth_key_id},
    )
    
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.post(
            "https://appleid.apple.com/auth/token",
            data={
                "client_id": settings.apple_oauth_client_id,
                "client_secret": client_secret,
                "code": code,
                "grant_type": "authorization_code",
                "redirect_uri": settings.public_url.rstrip("/") + "/api/v1/auth/apple/callback",
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        resp.raise_for_status()
        tokens = resp.json()
    
    identity_token = tokens.get("id_token")
    if not identity_token:
        raise ValueError("No identity token in response")
    
    return await verify_apple_identity_token(identity_token)
