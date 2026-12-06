import csv
from datetime import datetime
from io import BytesIO, StringIO

from openpyxl import load_workbook
import pytest
from sqlalchemy import delete

from app.models.saas import SyncLog
from app.services import log_history
from app.services.log_reports import LOG_HEADERS
from test_saas import environment, login, product


@pytest.fixture
def journal(environment):
    client, factory = environment
    identity = login(client)
    wid = identity["workspaces"][0]["id"]
    with factory() as db:
        for index, status in enumerate(("success", "missing", "error", "pending", "unknown")):
            snapshot = product(sku=f"000{index}", barcode="0001234567890123", height_cm="0", notes="Перевірити упаковку")
            db.add(SyncLog(id=f"event-{index}", workspace_id=wid, destination="prom", status=status,
                           message={"success": "Синхронізовано", "missing": "Відсутня вага", "error": "не шукає в фоксі", "pending": "Імпорт прийнято", "unknown": "чому пропустила? Перевірте доставку"}[status],
                           snapshot=snapshot, created_at=datetime(2026, 10, 17, 12, index)))
        db.commit()
    return client, factory, "/api/v1/workspaces/" + wid


def test_log_pagination_filters_and_summary(journal):
    client, _, base = journal
    page = client.get(base + "/logs/page?limit=2&destination=prom").json()
    assert page["total"] == 5
    assert [row["id"] for row in page["items"]] == ["event-4", "event-3"]
    assert page["counts"] == {"total": 5, "success": 1, "attention": 3, "pending": 1}
    assert page["items"][0]["tone"] == "attention"
    assert page["items"][0]["created_at"].endswith("Z")
    second = client.get(base + "/logs/page?limit=2&offset=2&destination=prom").json()
    assert [row["id"] for row in second["items"]] == ["event-2", "event-1"]
    attention = client.get(base + "/logs/page?status=attention&destination=prom").json()
    assert attention["total"] == 3 and attention["counts"] == page["counts"]
    for query, expected in (("q=фоксі", "error"), ("q=упаковку&status=missing", "missing"), ("q=0000", "success"), ("status=pending", "pending")):
        result = client.get(base + "/logs/page?" + query).json()
        assert result["total"] == 1
        assert result["items"][0]["status"] == expected
    assert client.get(base + "/logs/page?destination=google_sheets").json()["total"] == 0


def test_excel_report_types_colors_history_and_literal_text(journal):
    client, factory, base = journal
    with factory() as db:
        row = db.get(SyncLog, "event-0")
        row.snapshot = {**row.snapshot, "title": '=HYPERLINK("https://example.com")', "notes": "=1+1\x01"}
        db.commit()
    response = client.get(base + "/logs/export/xlsx?destination=prom&limit=1&offset=2")
    assert response.status_code == 200, response.text
    assert 'attachment; filename="sku-prim-log-data.xlsx"' == response.headers["content-disposition"]
    book = load_workbook(BytesIO(response.content))
    sheet = book.active
    assert [cell.value for cell in sheet[1]] == LOG_HEADERS
    assert sheet.max_row == 6  # Exports all matching pages, ignoring pagination.
    assert sheet.freeze_panes == "C2" and sheet.auto_filter.ref == "A1:L6"
    assert len(sheet.conditional_formatting) == 1
    assert not sheet.sheet_view.showGridLines
    records = {row[0].value: row for row in sheet.iter_rows(min_row=2)}
    for sku, color in (("0000", "DCFCE7"), ("0001", "FEF3C7"), ("0002", "FEE2E2"), ("0003", "F1F5F9"), ("0004", "FEF3C7")):
        assert all(cell.fill.fgColor.rgb.endswith(color) for cell in records[sku])
    row = records["0000"]
    assert row[1].value == "0001234567890123" and row[1].data_type == "s"
    assert row[2].data_type == "s" and row[2].value.startswith("=HYPERLINK")
    assert row[3].value == 0 and row[3].data_type == "n"
    assert row[6].value == 0.25
    assert row[7].value == "Синхронізовано\nПримітка до товару: =1+1"
    assert isinstance(row[10].value, datetime)
    assert row[11].value == "event-0"
    book.close()


def test_report_uses_same_status_filter_and_csv_is_safe(journal):
    client, factory, base = journal
    with factory() as db:
        row = db.get(SyncLog, "event-2")
        row.message = '=HYPERLINK("https://example.com")'
        row.snapshot = {**row.snapshot, "sku": "+0002"}
        db.commit()
    response = client.get(base + "/logs/export/csv?status=error")
    assert response.status_code == 200 and response.content.startswith(b"\xef\xbb\xbf")
    rows = list(csv.reader(StringIO(response.content.decode("utf-8-sig"))))
    assert rows[0] == LOG_HEADERS and len(rows) == 2
    assert rows[1][0] == "'+0002" and rows[1][1] == "0001234567890123"
    assert rows[1][3] == "0" and rows[1][7].startswith("'=HYPERLINK")
    assert rows[1][8] == "Помилка"


def test_log_dates_are_inclusive_utc_and_search_escapes_wildcards(journal):
    client, factory, base = journal
    with factory() as db:
        row = db.get(SyncLog, "event-0")
        row.snapshot = {**row.snapshot, "sku": "A%_B"}
        row.created_at = datetime(2026, 10, 17, 23, 59, 59, 999999)
        db.get(SyncLog, "event-1").created_at = datetime(2026, 10, 18)
        db.commit()
    response = client.get(base + "/logs/page", params={"date_from": "2026-10-17", "date_to": "2026-10-17", "q": "%_"}).json()
    assert response["total"] == 1 and response["items"][0]["id"] == "event-0"
    assert client.get(base + "/logs/page?date_to=2026-10-17").json()["total"] == 4
    assert client.get(base + "/logs/page?date_from=2026-10-18").json()["total"] == 1


@pytest.mark.parametrize("query", ["status=bogus", "limit=101", "offset=-1", "date_from=broken", "date_from=2026-10-18&date_to=2026-10-17", "destination=../other", "q=" + "a" * 201])
def test_log_query_validation(journal, query):
    client, _, base = journal
    for path in ("/logs/page?", "/logs/export/xlsx?"):
        response = client.get(base + path + query)
        assert response.status_code == 422
        assert response.json()["status"] == "error"


def test_export_limit_is_explicit_and_empty_export_has_headers(journal, monkeypatch):
    client, _, base = journal
    monkeypatch.setattr(log_history, "EXPORT_LIMIT", 3)
    assert client.get(base + "/logs/page").json()["export_limit"] == 3
    response = client.get(base + "/logs/export/xlsx")
    assert response.status_code == 422 and "Звузьте" in response.json()["message"]
    empty = client.get(base + "/logs/export/xlsx?q=absent")
    assert empty.status_code == 200
    book = load_workbook(BytesIO(empty.content))
    assert book.active.max_row == 1 and book.active.max_column == len(LOG_HEADERS)
    book.close()


def test_journal_is_workspace_scoped(journal):
    client, _, previous = journal
    login(client)
    assert client.get(previous + "/logs/page").status_code == 404
    assert client.get(previous + "/logs/export/xlsx").status_code == 404


def test_report_keeps_snapshot_after_product_changes(environment):
    client, _ = environment
    identity = login(client)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    card = client.post(base + "/products", json=product(title="Початкова назва")).json()
    assert client.put(base + "/products/" + card["id"], json={**product(title="Нова назва"), "version": card["version"]}).status_code == 200
    response = client.get(base + "/logs/export/xlsx?q=Початкова")
    book = load_workbook(BytesIO(response.content))
    assert book.active["C2"].value == "Початкова назва"
    assert book.active.max_row == 2
    book.close()
