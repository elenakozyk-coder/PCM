"""Correction workbooks preserve identifiers as text, including formula-like SKUs."""
from io import BytesIO

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter


def xlsx_report(headers, rows) -> bytes:
    workbook = Workbook(write_only=True)
    sheet = workbook.create_sheet("Імпорт постачальника")
    sheet.freeze_panes = "A2"
    for index in range(1, len(headers) + 1):
        sheet.column_dimensions[get_column_letter(index)].width = 24 if index < len(headers) else 70
    heading = []
    for value in headers:
        cell = WriteOnlyCell(sheet, value=str(value))
        cell.data_type = "s"
        cell.font = Font(name="Arial", size=10, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="0F766E")
        cell.alignment = Alignment(wrap_text=True, vertical="top")
        heading.append(cell)
    sheet.append(heading)
    count = 1
    for values in rows:
        status = values[-2]
        color = "FEF3C7" if status == "error" else "DCFCE7" if status in {"created", "updated"} else "F1F5F9"
        output = []
        for value in values:
            cell = WriteOnlyCell(sheet, value=value if value is not None else "")
            if isinstance(value, str):
                cell.data_type = "s"
                cell.number_format = "@"
            cell.fill = PatternFill("solid", fgColor=color)
            cell.font = Font(name="Arial", size=10, color="213B33")
            cell.alignment = Alignment(wrap_text=True, vertical="top")
            output.append(cell)
        sheet.append(output)
        count += 1
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{count}"
    buffer = BytesIO()
    workbook.save(buffer)
    workbook.close()
    return buffer.getvalue()
