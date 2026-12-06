from __future__ import annotations

import os
import json
import re
import importlib.util
from pathlib import Path
from typing import Any

from app.config import settings
from app.services.importer.xlsx_importer import XlsxImporter


class GoogleSheetsNotConfigured(RuntimeError):
    pass


class GoogleSheetsIntegration:
    scopes = ["https://www.googleapis.com/auth/spreadsheets"]
    export_fields = ["sku", "ean", "name", "height_cm", "width_cm", "length_cm", "weight_kg", "offer_id", "brand", "price", "stock", "category", "description", "image_url"]
    export_headers = {
        "sku": "Артикул",
        "ean": "Штрих код",
        "name": "Наименование",
        "height_cm": "Высота шт., см",
        "width_cm": "Ширина шт., см",
        "length_cm": "Длина шт., см",
        "weight_kg": "Вес шт. кг.",
    }

    @staticmethod
    def spreadsheet_id_from_url(value: str) -> str:
        value = value.strip()
        match = re.search(r"docs\.google\.com/spreadsheets/d/([\w-]+)", value)
        spreadsheet_id = match.group(1) if match else value
        if not re.fullmatch(r"[\w-]{20,}", spreadsheet_id):
            raise ValueError("Вставте коректне посилання Google Sheets або ID таблиці")
        return spreadsheet_id

    @staticmethod
    def credentials_path() -> Path | None:
        value = (os.getenv("GOOGLE_APPLICATION_CREDENTIALS") or settings.google_application_credentials).strip()
        path = Path(value).expanduser() if value else None
        return path if path and path.is_file() else None

    @classmethod
    def status(cls) -> dict[str, Any]:
        credentials_path = cls.credentials_path()
        client_available = importlib.util.find_spec("googleapiclient") is not None and importlib.util.find_spec("google.auth") is not None
        service_account_email = None
        credentials_valid = False
        if credentials_path:
            try:
                credential_data = json.loads(credentials_path.read_text(encoding="utf-8"))
                service_account_email = credential_data.get("client_email")
                credentials_valid = credential_data.get("type") == "service_account" and bool(service_account_email)
            except (OSError, ValueError):
                pass
        configured = credentials_valid and client_available
        return {
            "configured": configured,
            "credentials_file_found": credentials_valid,
            "client_available": client_available,
            "service_account_email": service_account_email,
            "message": "Доступ налаштовано" if configured else "Додайте JSON Service Account і встановіть залежності Google Sheets",
        }

    @classmethod
    def _api(cls):
        credentials_path = cls.credentials_path()
        if not credentials_path:
            raise GoogleSheetsNotConfigured(
                "Google Sheets ще не підключено: вкажіть GOOGLE_APPLICATION_CREDENTIALS у .env"
            )

        try:
            from google.oauth2.service_account import Credentials
            from googleapiclient.discovery import build
        except ImportError as exc:
            raise GoogleSheetsNotConfigured(
                "Не встановлено бібліотеки Google Sheets. Виконайте: pip install -r requirements.txt"
            ) from exc

        credentials = Credentials.from_service_account_file(str(credentials_path), scopes=cls.scopes)
        return build("sheets", "v4", credentials=credentials, cache_discovery=False).spreadsheets()

    @staticmethod
    def _quoted_range(worksheet: str, cells: str = "A:Z") -> str:
        title = worksheet.strip()
        if not title or len(title) > 100:
            raise ValueError("Вкажіть назву аркуша (до 100 символів)")
        return f"'{title.replace(chr(39), chr(39) * 2)}'!{cells}"

    def import_records(self, spreadsheet_id: str, worksheet: str) -> list[dict[str, Any]]:
        response = self._api().values().get(
            spreadsheetId=spreadsheet_id,
            range=self._quoted_range(worksheet),
            valueRenderOption="UNFORMATTED_VALUE",
        ).execute()
        return XlsxImporter()._normalize_records(response.get("values", []))

    def export_records(self, spreadsheet_id: str, worksheet: str, products: list[dict[str, Any]]) -> int:
        api = self._api()
        metadata = api.get(spreadsheetId=spreadsheet_id, fields="sheets.properties.title").execute()
        titles = {sheet["properties"]["title"] for sheet in metadata.get("sheets", [])}
        title = worksheet.strip()
        if not title or len(title) > 100:
            raise ValueError("Вкажіть назву аркуша (до 100 символів)")
        if title not in titles:
            api.batchUpdate(
                spreadsheetId=spreadsheet_id,
                body={"requests": [{"addSheet": {"properties": {"title": title}}}]},
            ).execute()

        attribute_names = sorted({
            name
            for product in products
            for name in product.get("approved_attributes", {})
        })
        headers = [self.export_headers.get(field, field) for field in self.export_fields] + attribute_names
        rows = [headers]
        for product in products:
            row = [product.get(field, "") for field in self.export_fields]
            approved = product.get("approved_attributes", {})
            row.extend(approved.get(name, "") for name in attribute_names)
            rows.append(row)

        cell_range = self._quoted_range(title, "A:ZZ")
        api.values().clear(spreadsheetId=spreadsheet_id, range=cell_range, body={}).execute()
        api.values().update(
            spreadsheetId=spreadsheet_id,
            range=self._quoted_range(title, "A1"),
            valueInputOption="USER_ENTERED",
            body={"values": rows},
        ).execute()
        return len(products)
