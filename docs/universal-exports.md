# Universal product export strategies

This stage implements the universal export core and adapters on Python/FastAPI with openpyxl, httpx, and the existing Google service-account integration. The existing vision response stays compatible; `from_generated_product()` bridges it into the universal model. Direct universal vision output and a destination-selector UI are subsequent integration work.

## Universal object

```json
{
  "title": "Біла футболка",
  "description": "Опис товару.\n\nДругий абзац.",
  "category": "Футболки",
  "price": "499.00",
  "currency": "UAH",
  "sku": "TS-001",
  "attributes": {"color": "Білий", "material": "Не визначено"},
  "image_urls": ["https://example.com/photo.jpg"]
}
```

Prices use Decimal and JSON strings to avoid floating-point loss. Unknown price and currency are null. Image URLs must come from real uploads/storage; the bridge does not invent URLs. ISO currency codes must also be checked against the destination's supported currencies.

## Register and dispatch

```python
from functools import partial
from app.schemas.universal_product import UniversalProduct
from app.services.exporter.export_service import ExportService
from app.services.exporter.tabular_adapters import ExcelAdapter, CsvAdapter
from app.services.exporter.google_sheets_adapter import GoogleSheetsAdapter
from app.services.exporter.marketplace_adapter import MarketplaceAdapter, build_marketplace_payload

service = ExportService({
    "excel": ExcelAdapter(),
    "csv": CsvAdapter(),
    "google_sheets": GoogleSheetsAdapter("YOUR_SPREADSHEET_ID", "Products"),
    "store": MarketplaceAdapter(
        name="store",
        endpoint="https://your-store.example/api/products",
        headers={"Authorization": "Bearer SERVER_SECRET"},
        mapper=partial(build_marketplace_payload, fields={
            "title": "product.name",
            "description": "product.description",
            "sku": "product.sku",
            "price": "product.price.amount",
            "currency": "product.price.currency",
            "category": "product.category.name",
            "attributes": "product.attributes",
            "image_urls": "product.images",
        }, defaults={"status": "draft"}),
    ),
})

# In an async backend handler:
# result = await service.export(product, destination="excel")
# Download adapters return bytes; API adapters return delivery metadata.
```

Mappings are trusted server-side configuration. For destination category IDs, use a transform backed by a reviewed category lookup. A marketplace needing numeric amounts can provide a `price` transform; use its documented precision rules. The generic mapper has no platform-specific required-field or enum knowledge.

## Tabular layout

Excel, CSV, and Sheets all use these columns in order:

`sku, title, description, category, price, currency, attributes, image_urls`

Attributes and images are JSON cell strings, preserving arbitrary attributes without shifting later rows. Prices and SKUs are text in XLSX to preserve exact decimals and leading zeros. CSV formula-like values have an apostrophe prefix; CSV is a spreadsheet-safe interchange representation, not a byte-exact round trip for those fields.

## Google Sheets setup

Set `GOOGLE_APPLICATION_CREDENTIALS`, share the spreadsheet with the service-account email, and create the target worksheet. Initialize A1:H1 with the eight headers above. Header verification refuses incompatible worksheets and does not rewrite existing data. Concurrent appends are delegated to the Sheets API. There is no automatic retry or exactly-once guarantee; check the destination before retrying an ambiguous delivery.

## HTTP endpoints

The routes use the existing server-only bearer authorization. A browser must call through its authenticated backend proxy; do not expose `AI_GENERATION_TOKEN` in frontend code.

- `GET /api/product-exports/destinations`: configured, enabled destinations.
- `POST /api/product-exports/excel`: XLSX attachment, universal product JSON body.
- `POST /api/product-exports/csv`: UTF-8 BOM CSV attachment.
- `POST /api/product-exports/marketplace-preview`: generic JSON payload without a network write.
- `POST /api/product-exports/google_sheets`: append to the configured spreadsheet.

Configure `UNIVERSAL_EXPORT_SPREADSHEET_ID` and `UNIVERSAL_EXPORT_WORKSHEET` server-side. External writes honor the application's `READ_ONLY_MODE` and `ALLOW_API_UPDATES`; enable them deliberately for API exports. The reusable adapter classes themselves do not apply application policy, so direct callers must enforce their own permissions. Register marketplace adapters in `get_export_service()` after configuring real endpoint credentials and mappings. Do not accept arbitrary endpoints or headers from client input.

To download from a browser proxy, POST the product JSON, read the successful response as a Blob, create an object URL, click an anchor with `download="product.xlsx"`, then revoke the object URL. Display destination-specific errors; do not report success before the request completes.

## Tests

`python -m unittest discover -s tests -p test_export_service.py -v`

Six tests verify schema validation, nested payload mapping, precision, XLSX/CSV contents, Sheets RAW append and strategy dispatch. Google and marketplace APIs are mocked; actual credentials and live API contracts have not been verified.
