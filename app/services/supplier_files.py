"""Bounded parsers for uploaded supplier files; never fetch URLs or evaluate cells."""
import csv
import json
from dataclasses import dataclass
from datetime import date, datetime
from io import BytesIO, StringIO
import re
from zipfile import BadZipFile, ZipFile

from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException
from openpyxl import load_workbook

MAX_BYTES = 10 * 1024 * 1024
MAX_ROWS = 30000
MAX_COLUMNS = 512
MAX_CELLS = 600000
MAX_TEXT = 20 * 1024 * 1024
MAX_CELL = 32767


class FileError(ValueError):
    pass


@dataclass
class SourceRow:
    number: int
    values: list[str]
    errors: dict[str, str]


@dataclass
class ParsedFile:
    columns: list[dict]
    rows: list[SourceRow]
    note: str


def cell_text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (datetime, date)):
        value = value.isoformat()
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    result = str(value)
    if len(result) > MAX_CELL:
        raise FileError("Комірка перевищує 32 767 символів — межу Excel")
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", result):
        raise FileError("Файл містить заборонені керівні символи; приберіть їх перед імпортом")
    return result


def collect(records, header_row: int, note: str) -> ParsedFile:
    headers, rows, cells, characters = None, [], 0, 0
    for number, values, errors in records:
        if number < header_row:
            continue
        if len(values) > MAX_COLUMNS:
            raise FileError(f"Підтримується до {MAX_COLUMNS} колонок")
        values = [cell_text(value) for value in values]
        cells += len(values)
        characters += sum(map(len, values))
        if cells > MAX_CELLS or characters > MAX_TEXT:
            raise FileError("Забагато даних у файлі. Розділіть його на менші частини")
        if headers is None:
            if not any(value.strip() for value in values):
                continue
            headers = values
            continue
        if not any(value.strip() for value in values):
            continue
        if len(rows) >= MAX_ROWS:
            raise FileError(f"Підтримується до {MAX_ROWS} товарів за один імпорт")
        if len(values) > len(headers) and any(value.strip() for value in values[len(headers):]):
            raise FileError(f"Запис {number} містить більше колонок, ніж заголовок")
        rows.append(SourceRow(number, (values + [""] * len(headers))[:len(headers)], errors))
    if not headers or not rows:
        raise FileError("У файлі немає товарів після рядка заголовків")
    columns = [{"key": f"c{index}", "label": value.strip()[:150] or f"Колонка {index + 1}",
                "sample": next((row.values[index][:100] for row in rows[:20] if row.values[index].strip()), "")}
               for index, value in enumerate(headers)]
    parsed = ParsedFile(columns, rows, note)
    return prom_characteristics(parsed)


def prom_characteristics(parsed):
    """Prom exports repeat name/unit/value triples; column labels need not be unique."""
    from app.services.supplier_mapping import normalize_header
    labels = [normalize_header(c["label"]) for c in parsed.columns]
    names = {normalize_header(value) for value in ("Назва_Характеристики", "Название_Характеристики")}
    units = {normalize_header(value) for value in ("Одиниця_виміру_Характеристики", "Единица_измерения_Характеристики", "Измерение_Характеристики")}
    values = {normalize_header(value) for value in ("Значення_Характеристики", "Значение_Характеристики")}
    triples = [i for i, label in enumerate(labels) if label in names]
    if not triples:
        return parsed
    if len(parsed.columns) >= MAX_COLUMNS:
        raise FileError("Забагато колонок для зіставлення характеристик Prom")
    if any(i + 2 >= len(labels) or labels[i + 1] not in units or labels[i + 2] not in values for i in triples):
        raise FileError("Prom: потрібен порядок колонок «Назва / Одиниця виміру / Значення характеристики»")
    key = f"c{len(parsed.columns)}"
    for row in parsed.rows:
        attributes = {}
        for index in triples:
            name, unit, value = (row.values[index + offset].strip() for offset in range(3))
            error = next((row.errors[f"c{index + offset}"] for offset in range(3) if f"c{index + offset}" in row.errors), None)
            if error:
                row.errors[key] = error
            if not name and not value and not unit:
                continue
            if not name or len(name) > 100 or name in attributes:
                row.errors[key] = "Характеристика Prom: порожня, задовга або повторна назва"
                continue
            parts = [part.strip() for part in value.split("|")]
            content = parts if len(parts) > 1 else value
            attributes[name] = {"value": content, "unit": unit} if unit else content
        encoded = json.dumps(attributes, ensure_ascii=False)
        row.values.append(cell_text(encoded))
    parsed.columns.append({"key": key, "label": "Характеристики Prom · JSON", "sample": str(len(triples)) + " блоків"})
    return parsed


def csv_file(raw: bytes, header_row: int) -> ParsedFile:
    encodings = ["utf-16"] if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else ["utf-8-sig", "cp1251"]
    text = None
    for encoding in encodings:
        try:
            text = raw.decode(encoding)
            break
        except UnicodeError:
            pass
    if text is None or "\x00" in text:
        raise FileError("Не вдалося прочитати кодування CSV. Збережіть файл як UTF-8")
    try:
        dialect = csv.Sniffer().sniff(text[:8192], delimiters=",;\t|")
        delimiter = dialect.delimiter
    except csv.Error:
        delimiter = ";" if text.partition("\n")[0].count(";") > text.partition("\n")[0].count(",") else ","
    try:
        reader = csv.reader(StringIO(text, newline=""), delimiter=delimiter, strict=True)
        return collect(((number, row, {}) for number, row in enumerate(reader, 1)), header_row, f"CSV · роздільник {repr(delimiter)}")
    except csv.Error:
        raise FileError("Некоректний CSV: перевірте лапки та роздільник") from None


def xlsx_file(raw: bytes, header_row: int, sheet_name: str) -> ParsedFile:
    try:
        with ZipFile(BytesIO(raw)) as archive:
            entries = archive.infolist()
            if len(entries) > 2000 or sum(entry.file_size for entry in entries) > 80 * 1024 * 1024:
                raise FileError("Excel-файл завеликий після розпакування")
            if any(entry.flag_bits & 1 for entry in entries):
                raise FileError("Захищений паролем Excel не підтримується")
        workbook = load_workbook(BytesIO(raw), read_only=True, data_only=False, keep_links=False)
    except (BadZipFile, OSError, ValueError, KeyError, DefusedXmlException):
        raise FileError("Не вдалося відкрити XLSX. Перевірте, що це справжня книга Excel") from None
    try:
        if sheet_name and sheet_name not in workbook.sheetnames:
            raise FileError("Вказаний аркуш відсутній у книзі")
        sheet = workbook[sheet_name] if sheet_name else workbook.worksheets[0]
        sheet.reset_dimensions()
        def records():
            # Hard bounds also protect against deliberately forged dimensions.
            for number, row in enumerate(sheet.iter_rows(), 1):
                if number > MAX_ROWS + header_row:
                    raise FileError(f"Excel містить більше {MAX_ROWS} рядків після заголовка, включно з порожніми")
                if len(row) > MAX_COLUMNS:
                    raise FileError(f"Підтримується до {MAX_COLUMNS} колонок")
                values, errors = [], {}
                for index, cell in enumerate(row):
                    value = cell.value
                    if cell.data_type == "f":
                        errors[f"c{index}"] = "Формула Excel: замініть її обчисленим значенням"
                    if isinstance(value, (int, float)) and not isinstance(value, bool) and re.fullmatch(r"0{2,100}", cell.number_format or ""):
                        if int(value) == value:
                            value = str(int(value)).zfill(len(cell.number_format))
                    values.append(cell_text(value))
                while values and not values[-1]:
                    values.pop()
                yield number, values, errors
        return collect(records(), header_row, f"Excel · {sheet.title} · заголовки з рядка {header_row}")
    finally:
        workbook.close()


def xml_file(raw: bytes) -> ParsedFile:
    try:
        parser = ElementTree.iterparse(BytesIO(raw), events=("start", "end"), forbid_dtd=True, forbid_entities=True, forbid_external=True)
        count, depth = 0, 0
        for event, node in parser:
            if event == "start":
                count += 1
                depth += 1
                if count > 100000 or depth > 64:
                    raise FileError("XML містить забагато або надто глибоко вкладені елементи")
            else:
                depth -= 1
        root = parser.root
    except FileError:
        raise
    except (ElementTree.ParseError, DefusedXmlException, ValueError):
        raise FileError("Некоректний XML/YML або заборонений DTD/entity") from None
    nodes = list(root.iter())
    if len(nodes) > 100000:
        raise FileError("XML містить забагато елементів")
    def tag(node):
        return node.tag.rsplit("}", 1)[-1] if isinstance(node.tag, str) else ""
    categories = {node.attrib["id"]: "".join(node.itertext()).strip() for node in nodes if tag(node) == "category" and "id" in node.attrib}
    record_tag = next((name for name in ("offer", "product", "item") if any(tag(node).casefold() == name for node in nodes)), "offer")
    offers = [node for node in nodes if tag(node).casefold() == record_tag]
    if not offers or len(offers) > MAX_ROWS:
        raise FileError(f"XML має містити від 1 до {MAX_ROWS} елементів offer/product/item")
    records, headers = [], []
    for node in offers:
        record = {"@" + key: value for key, value in node.attrib.items()}
        for child in node:
            name = tag(child)
            if name == "param":
                name = "param:" + child.attrib.get("name", "")
            value = "".join(child.itertext()).strip()
            if name == "categoryId":
                value = categories.get(value, value)
            record[name] = record[name] + "\n" + value if name in record else value
        for name in record:
            if name not in headers:
                headers.append(name)
                if len(headers) > MAX_COLUMNS:
                    raise FileError(f"Підтримується до {MAX_COLUMNS} XML-полів")
        records.append(record)
    source = [(0, headers, {})]
    source.extend((index, [record.get(name, "") for name in headers], {}) for index, record in enumerate(records, 1))
    return collect(source, 0, "XML/YML · offer/product/item")


def parse_file(raw: bytes, filename: str, header_row: int = 1, sheet_name: str = "") -> ParsedFile:
    if not raw or len(raw) > MAX_BYTES:
        raise FileError("Оберіть непорожній файл розміром до 10 МБ")
    extension = filename.rsplit(".", 1)[-1].lower()
    if extension == "xlsx":
        return xlsx_file(raw, header_row, sheet_name)
    if extension == "csv":
        return csv_file(raw, header_row)
    if extension in {"xml", "yml"}:
        return xml_file(raw)
    raise FileError("Підтримуються XLSX, CSV та XML/YML. Старий XLS збережіть як XLSX")
