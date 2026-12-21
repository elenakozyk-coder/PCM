import logging
from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException as StarletteHTTPException
from app.services.error_levels import LOCK_MESSAGE, http_severity

logger = logging.getLogger(__name__)


def install_error_handlers(app):
    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc):
        message = exc.detail.get("message", "Помилка запиту") if isinstance(exc.detail, dict) else str(exc.detail)
        metadata = {key: exc.detail[key] for key in ("severity", "error_id", "workspace_id", "incident_id", "renew_at", "locked_until") if isinstance(exc.detail, dict) and key in exc.detail}
        provider_error_code = exc.detail.get("code") if isinstance(exc.detail, dict) else None
        if isinstance(provider_error_code, str) and len(provider_error_code) <= 64 and provider_error_code.replace("_", "").isalnum():
            metadata["error_code"] = provider_error_code
        if exc.status_code == 403:
            from app.services.lockdown import record_denial
            incident = record_denial(request)
            if incident:
                return JSONResponse({"status": "error", "code": 423, "message": LOCK_MESSAGE, "severity": "security", "error_id": "WORKSPACE_LOCKED", **incident}, status_code=423)
        return JSONResponse({"status": "error", "code": exc.status_code, "message": message, "severity": http_severity(exc.status_code), **metadata}, status_code=exc.status_code, headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc):
        fields = ", ".join(".".join(str(p) for p in e["loc"][1:]) for e in exc.errors()[:5])
        return JSONResponse({"status": "error", "code": 422, "message": "Перевірте поля: " + fields, "severity": "warning"}, status_code=422)

    @app.exception_handler(IntegrityError)
    async def conflict(request: Request, exc):
        return JSONResponse({"status": "error", "code": 409, "message": "Запис із такими даними вже існує. Оновіть сторінку", "severity": "warning"}, status_code=409)

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, exc):
        logger.error("Unhandled backend error", exc_info=exc)
        return JSONResponse({"status": "error", "code": 500, "message": "Внутрішня помилка сервера. Спробуйте пізніше", "severity": "critical"}, status_code=500)
