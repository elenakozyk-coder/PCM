from __future__ import annotations

from functools import lru_cache
import json
from threading import Lock

from google.auth.transport.requests import Request
from google.oauth2.service_account import Credentials
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_random_exponential

from app.services.integrations.google_sheets import GoogleSheetsIntegration
from app.services.security import fail

_lock = Lock()


def service_account_email() -> str | None:
    path = GoogleSheetsIntegration.credentials_path()
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("client_email") if path else None
    except (OSError, ValueError):
        return None


@lru_cache(maxsize=4)
def credentials(path: str):
    return Credentials.from_service_account_file(path, scopes=GoogleSheetsIntegration.scopes)


def sheets_api():
    path = GoogleSheetsIntegration.credentials_path()
    if not path:
        fail(503, "Додайте GOOGLE_APPLICATION_CREDENTIALS для Google Sheets")
    # Reuse refreshed tokens, but create a per-call HTTP service (discovery clients aren't thread-safe).
    with _lock:
        auth = credentials(str(path))
        if not auth.valid:
            auth.refresh(Request())
        return build("sheets", "v4", credentials=auth, cache_discovery=False).spreadsheets()


@retry(retry=retry_if_exception(lambda exc: isinstance(exc, HttpError) and exc.resp.status == 429), wait=wait_random_exponential(min=1, max=10), stop=stop_after_attempt(4), reraise=True)
def execute(request):
    # Retry an explicit rate-limit rejection; never retry uncertain append delivery.
    return request.execute(num_retries=0)
