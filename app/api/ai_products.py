from __future__ import annotations

import asyncio
import secrets

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from starlette.concurrency import run_in_threadpool

from app.config import settings
from app.schemas.ai_product import GeneratedProduct
from app.services.ai.product_generation import MAX_IMAGE_BYTES, GenerationError, generate_product, normalize_image

router = APIRouter(prefix="/api/ai", tags=["AI Product Generation"])
bearer = HTTPBearer(auto_error=False)
slots = asyncio.Semaphore(4)


def authorize(credentials: HTTPAuthorizationCredentials | None = Depends(bearer)) -> None:
    token = settings.ai_generation_token.get_secret_value()
    if not token:
        raise HTTPException(503, detail={"code": "AUTH_NOT_CONFIGURED", "message": "Доступ до AI не налаштований"})
    if credentials is None or not secrets.compare_digest(credentials.credentials, token):
        raise HTTPException(401, detail={"code": "UNAUTHORIZED", "message": "Потрібна авторизація"}, headers={"WWW-Authenticate": "Bearer"})


@router.post("/generate-product", response_model=GeneratedProduct, dependencies=[Depends(authorize)])
async def generate_product_route(file: UploadFile = File(...)) -> GeneratedProduct:
    acquired = False
    try:
        try:
            await asyncio.wait_for(slots.acquire(), timeout=0.1)
            acquired = True
        except asyncio.TimeoutError:
            raise GenerationError("SERVER_BUSY", "Сервіс зайнятий. Спробуйте пізніше", 503)
        # Bounded reads and decoded-image validation avoid trusting MIME headers or filenames.
        raw = await file.read(MAX_IMAGE_BYTES + 1)
        image = await run_in_threadpool(normalize_image, raw)
        try:
            return await asyncio.wait_for(generate_product(image), timeout=60)
        except asyncio.TimeoutError:
            raise GenerationError("AI_TIMEOUT", "Час очікування AI вичерпано", 504)
    except GenerationError as exc:
        raise HTTPException(exc.status, detail={"code": exc.code, "message": exc.message}) from exc
    finally:
        if acquired:
            slots.release()
        await file.close()
