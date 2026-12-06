from __future__ import annotations

from pathlib import Path

from openpyxl import Workbook


class XlsxExporter:
    def export_products(self, products: list[dict], output_path: str | Path) -> str:
        out = Path(output_path)
        out.parent.mkdir(parents=True, exist_ok=True)

        workbook = Workbook()
        sheet = workbook.active
        if products:
            headers = list(products[0].keys())
            sheet.append(headers)
            for product in products:
                sheet.append([product.get(header, "") for header in headers])
        else:
            sheet.append(["sku", "brand", "name", "category", "status"])

        workbook.save(out)
        return str(out)
