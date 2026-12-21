import re
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Response
from fastapi.responses import JSONResponse
from pydantic import Field
from sqlalchemy.orm import Session

from app.config import settings
from app.database.session import get_db
from app.models.saas import User, Workspace
from app.schemas.saas import Input
from app.services.ai import workspace_provider
from app.services.ai.openrouter_transport import MODEL_PATTERN, call_openrouter, is_free
from app.services.rbac import require_permission
from app.services.security import current_user, fail, rate_limit, ready_workspace

router = APIRouter(prefix="/api/ai/openrouter", tags=["OpenRouter"])


class TextPart(Input):
    type: Literal["text"]
    text: str = Field(max_length=40000)


class ImageURL(Input):
    url: str = Field(max_length=4_000_000, pattern=r"^data:image/(jpeg|png|webp);base64,[a-zA-Z0-9+/=]+$")


class ImagePart(Input):
    type: Literal["image_url"]
    image_url: ImageURL


class ChatMessage(Input):
    role: Literal["system", "user"]
    content: Annotated[str, Field(max_length=40000)] | Annotated[list[TextPart | ImagePart], Field(min_length=1, max_length=2)]


class Completion(Input):
    model: str = Field(pattern=MODEL_PATTERN)
    messages: list[ChatMessage] = Field(min_length=2, max_length=2)
    temperature: float = Field(default=0.35, ge=0, le=1)
    max_tokens: int = Field(default=2500, ge=20, le=8192)


class ProxyRequest(Input):
    operation: Literal["key", "completion"]
    completion: Completion | None = None


@router.get("")
def proxy_status(
    response: Response,
    workspace: Workspace = Depends(ready_workspace),
):
    response.headers["Cache-Control"] = "no-store"
    return {"enabled": settings.openrouter_proxy_enabled}


@router.post("")
async def proxy_openrouter(
    payload: ProxyRequest,
    workspace: Workspace = Depends(ready_workspace),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    browser_key: Annotated[str | None, Header(alias="X-OpenRouter-Key")] = None,
    browser_model: Annotated[str | None, Header(alias="X-OpenRouter-Model")] = None,
):
    require_permission(db, workspace, user, "products:write")
    if not settings.openrouter_proxy_enabled:
        fail(501, "Проксі OpenRouter вимкнено")
    if browser_key and not re.fullmatch(r"[!-~]{1,2000}", browser_key):
        fail(422, "Некоректний формат API-ключа OpenRouter")
    stored = {} if browser_key else workspace_provider.resolve(db, workspace.id)
    key = browser_key or stored.get("workspace_key") or settings.openrouter_api_key.get_secret_value()
    if not key:
        fail(503, "API-ключ OpenRouter не вказано")
    completion = None
    if payload.operation == "completion":
        if payload.completion is None:
            fail(422, "Вкажіть параметри генерації OpenRouter")
        completion = payload.completion.model_dump()
        if browser_model and browser_model != completion["model"]:
            fail(422, "Модель OpenRouter у заголовку не відповідає запиту")
        if not browser_key and not stored.get("workspace_key") and settings.ai_free_only and not is_free(completion["model"]):
            fail(403, "Для серверного ключа дозволено лише безкоштовні моделі OpenRouter")
    rate_limit(db, "openrouter-proxy:" + workspace.id + ":" + user.id, 600, 3600)
    db.commit()
    status, data = await call_openrouter(key, completion)
    return JSONResponse({"origin": "openrouter", **data}, status_code=status, headers={"Cache-Control": "no-store"})
