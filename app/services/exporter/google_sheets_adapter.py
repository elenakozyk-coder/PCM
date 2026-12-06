from __future__ import annotations

from dataclasses import dataclass
from starlette.concurrency import run_in_threadpool

from app.schemas.universal_product import UniversalProduct
from app.services.exporter.export_service import ExportError, ExportResult
from app.services.exporter.tabular_adapters import HEADERS, product_row
from app.services.integrations.google_sheets import GoogleSheetsIntegration


def push_to_google_sheets(product: UniversalProduct, *, spreadsheet_id: str, worksheet: str, api=None) -> dict:
    """Append through service-account auth; never clear existing worksheet contents."""
    spreadsheet_id = GoogleSheetsIntegration.spreadsheet_id_from_url(spreadsheet_id)
    row = product_row(product)
    header_range = GoogleSheetsIntegration._quoted_range(worksheet, "A1:H1")
    try:
        api = api if api is not None else GoogleSheetsIntegration._api()
        headers = api.values().get(spreadsheetId=spreadsheet_id, range=header_range).execute().get("values", [])
        if headers != [list(HEADERS)]:
            raise ExportError("SHEET_SCHEMA_MISMATCH", "Initialize worksheet A1:H1 with the universal export headers")
        response = api.values().append(
            spreadsheetId=spreadsheet_id,
            range=GoogleSheetsIntegration._quoted_range(worksheet, "A:H"),
            valueInputOption="RAW", insertDataOption="INSERT_ROWS",
            body={"majorDimension": "ROWS", "values": [row]},
        ).execute(num_retries=0)
    except ExportError:
        raise
    except Exception as exc:
        raise ExportError("SHEETS_DELIVERY_FAILED", "Sheets export failed; check the worksheet before retrying") from exc
    return {"spreadsheet_id": spreadsheet_id, "updated_range": response.get("updates", {}).get("updatedRange"), "updated_rows": response.get("updates", {}).get("updatedRows", 0)}


@dataclass
class GoogleSheetsAdapter:
    spreadsheet_id: str
    worksheet: str = "Products"
    api: object | None = None

    async def export(self, product: UniversalProduct) -> ExportResult:
        metadata = await run_in_threadpool(push_to_google_sheets, product, spreadsheet_id=self.spreadsheet_id, worksheet=self.worksheet, api=self.api)
        return ExportResult("google_sheets", metadata=metadata)


pushToGoogleSheets = push_to_google_sheets
