from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response

from app.api.ai_products import authorize
from app.config import settings
from app.schemas.universal_product import UniversalProduct
from app.services.exporter.export_service import ExportError, ExportService
from app.services.exporter.tabular_adapters import ExcelAdapter, CsvAdapter
from app.services.exporter.google_sheets_adapter import GoogleSheetsAdapter
from app.services.exporter.marketplace_adapter import build_marketplace_payload

router = APIRouter(prefix="/api/product-exports", tags=["Product exports"], dependencies=[Depends(authorize)])


def get_export_service() -> ExportService:
    adapters = {"excel": ExcelAdapter(), "csv": CsvAdapter()}
    if settings.universal_export_spreadsheet_id:
        adapters["google_sheets"] = GoogleSheetsAdapter(settings.universal_export_spreadsheet_id, settings.universal_export_worksheet)
    # Register named MarketplaceAdapter instances here using server-owned config.
    return ExportService(adapters)


@router.get("/destinations")
def destinations(service: ExportService = Depends(get_export_service)):
    return {"destinations": [name for name in service.destinations if name in {"excel", "csv"} or (not settings.read_only_mode and settings.allow_api_updates)]}


@router.post("/marketplace-preview")
def marketplace_preview(product: UniversalProduct):
    return build_marketplace_payload(product)


@router.post("/{destination}")
async def export_product(destination: str, product: UniversalProduct, service: ExportService = Depends(get_export_service)):
    if destination not in service.destinations:
        raise HTTPException(422, detail={"code": "UNKNOWN_DESTINATION", "message": "Destination is not configured"})
    if destination not in {"excel", "csv"} and (settings.read_only_mode or not settings.allow_api_updates):
        raise HTTPException(403, detail={"code": "API_UPDATES_DISABLED", "message": "External API exports are disabled"})
    try:
        result = await service.export(product, destination)
    except ExportError as exc:
        raise HTTPException(502, detail={"code": exc.code, "message": str(exc)}) from exc
    if result.content is not None:
        return Response(result.content, media_type=result.media_type, headers={"Content-Disposition": f'attachment; filename="{result.filename}"'})
    return {"destination": result.destination, "metadata": result.metadata}
