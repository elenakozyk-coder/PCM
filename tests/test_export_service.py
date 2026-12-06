import asyncio
import csv
from decimal import Decimal
from io import BytesIO, StringIO
import os
import unittest
from unittest.mock import Mock

os.environ["DEBUG"] = "false"

import httpx
from openpyxl import load_workbook
from pydantic import ValidationError

from app.schemas.universal_product import UniversalProduct
from app.services.exporter.export_service import ExportError, ExportService
from app.services.exporter.tabular_adapters import HEADERS, ExcelAdapter, export_to_excel, export_to_csv
from app.services.exporter.marketplace_adapter import build_marketplace_payload, MarketplaceAdapter
from app.services.exporter.google_sheets_adapter import push_to_google_sheets


def product(**changes):
    return UniversalProduct(**({"title": "=HYPERLINK(\"https://example.com\")", "description": "Опис товару", "category": "Одяг", "sku": "001", "price": "12.30", "currency": "UAH", "attributes": {"Колір": "Білий"}, "image_urls": ["https://example.com/photo.jpg"]} | changes))


class ExportTests(unittest.TestCase):
    def test_nested_mapping_and_precision(self):
        payload = build_marketplace_payload(product(), fields={"title": "product.name", "price": "product.price"}, defaults={"status": "draft"})
        self.assertEqual(payload, {"product": {"name": product().title, "price": "12.30"}, "status": "draft"})
        self.assertNotIn("price", build_marketplace_payload(product(price=None, currency=None)))
        with self.assertRaises(ExportError):
            build_marketplace_payload(product(), fields={"title": "a", "category": "a.b"})

    def test_currency_validation(self):
        with self.assertRaises(ValidationError):
            product(currency=None)
        with self.assertRaises(ValidationError):
            product(price=Decimal("-1"))

    def test_xlsx_roundtrip(self):
        workbook = load_workbook(BytesIO(export_to_excel(product())))
        sheet = workbook.active
        self.assertEqual(tuple(c.value for c in sheet[1]), HEADERS)
        self.assertEqual(sheet["A2"].value, "001")
        self.assertEqual(sheet["B2"].data_type, "s")
        self.assertEqual(sheet["E2"].value, "12.30")
        workbook.close()

    def test_csv_roundtrip(self):
        rows = list(csv.reader(StringIO(export_to_csv(product()).decode("utf-8-sig"))))
        self.assertEqual(rows[0], list(HEADERS))
        self.assertTrue(rows[1][1].startswith("'="))
        self.assertIn("Білий", rows[1][6])

    def test_sheets_appends_raw(self):
        api = Mock()
        api.values().get().execute.return_value = {"values": [list(HEADERS)]}
        api.values().append().execute.return_value = {"updates": {"updatedRows": 1, "updatedRange": "Products!A2:H2"}}
        result = push_to_google_sheets(product(), spreadsheet_id="a" * 25, worksheet="Bob's products", api=api)
        self.assertEqual(result["updated_rows"], 1)
        args = api.values().append.call_args.kwargs
        self.assertEqual(args["valueInputOption"], "RAW")
        self.assertEqual(args["range"], "'Bob''s products'!A:H")
        api.values().clear.assert_not_called()
        api.values().get().execute.return_value = {"values": [["wrong"]]}
        with self.assertRaises(ExportError):
            push_to_google_sheets(product(), spreadsheet_id="a" * 25, worksheet="Products", api=api)

    def test_service_and_marketplace(self):
        async def check():
            service = ExportService({"excel": ExcelAdapter()})
            result = await service.export(product(), "excel")
            self.assertEqual(result.filename, "product.xlsx")
            with self.assertRaises(ExportError):
                await service.export(product(), "unknown")
            requests = []
            def handler(request):
                requests.append(request)
                return httpx.Response(201)
            adapter = MarketplaceAdapter("example", "https://example.com/products", transport=httpx.MockTransport(handler))
            result = await adapter.export(product())
            self.assertEqual(result.metadata["status_code"], 201)
            self.assertEqual(len(requests), 1)
        asyncio.run(check())
