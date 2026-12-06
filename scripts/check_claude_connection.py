"""Check the configured key/model via metadata without generating content."""
from pathlib import Path
import sys
from urllib.parse import quote

import httpx
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.config import settings
from app.services.ai.anthropic_client import ensure_provider


def main() -> int:
    try:
        ensure_provider()
    except HTTPException as error:
        print(error.detail)
        return 1
    try:
        with httpx.Client(timeout=15) as client:
            response = client.get("https://api.anthropic.com/v1/models/" + quote(settings.anthropic_model, safe=""), headers={
                "x-api-key": settings.anthropic_api_key.get_secret_value(), "anthropic-version": "2023-06-01",
            })
        if response.status_code in {401, 403}:
            print("Anthropic відхилив ключ. Перевірте ANTHROPIC_API_KEY.")
            return 1
        if response.status_code == 404:
            print("Модель недоступна для цього акаунту. Перевірте ANTHROPIC_MODEL.")
            return 1
        response.raise_for_status()
        data = response.json()
        if not isinstance(data, dict) or not isinstance(data.get("id"), str):
            raise ValueError("Invalid model metadata")
        if data.get("lifecycle") == "retired" or data.get("capabilities", {}).get("image_input", {}).get("supported") is False:
            print("Вибрана модель недоступна або не підтримує фото.")
            return 1
    except (httpx.HTTPError, ValueError, TypeError, AttributeError):
        print("Не вдалося перевірити модель. Перевірте мережу та доступ до Anthropic.")
        return 1
    print("Доступ до налаштованої моделі підтверджено. Генерація та фото не надсилались.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
