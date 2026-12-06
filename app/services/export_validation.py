"""Local, side-effect-free checks. Remote acceptance is never implied by this report."""
from decimal import Decimal, InvalidOperation

from app.services.rich_text import plain_text


def issue(code, field, message, *, severity="error"):
    return {"code": code, "field": field, "message": message, "severity": severity}


def inspect_product(product, destination):
    problems = []
    for field, label in (("sku", "артикул"), ("title", "назву"), ("description", "опис")):
        value = str(product.get(field) or "")
        if not (plain_text(value) if field == "description" else value).strip():
            problems.append(issue("required", field, f"Заповніть {label} товару"))
    price = product.get("price")
    if price is not None or destination in {"prom", "prom_import", "prom_xlsx"}:
        try:
            amount = Decimal(str(price))
            if not amount.is_finite() or amount < 0 or (destination in {"prom", "prom_import", "prom_xlsx"} and amount == 0):
                raise ValueError()
        except (InvalidOperation, ValueError, TypeError):
            problems.append(issue("invalid_price", "price", "Prom: вкажіть додатну ціну товару" if destination == "prom" else "Ціна має бути невід’ємним скінченним числом"))
    if not product.get("category"):
        problems.append(issue("missing_category", "category", "Категорію ще не визначено", severity="warning"))
    if product.get("status") not in {"confirmed", "synced"}:
        problems.append(issue("review_required", "status", "Перед експортом підтвердьте картку після перевірки", severity="warning"))
    if not product.get("image_url") and not product.get("image_urls"):
        problems.append(issue("missing_image", "image_urls", "У локальній картці немає фото; перевірте вимоги каналу", severity="warning"))
    if destination in {"prom_import", "prom_xlsx"}:
        from app.services.prom_files import product_row
        from app.services.prom_integration import PromError
        try:
            product_row(product)
        except PromError as exc:
            problems.append(issue("prom_file_validation", "product", exc.message))
    return problems


def build_report(products, destinations, *, guest=False, connections=(), prom_configured=False, sheets_ready=False):
    by_destination = {connection.destination: connection for connection in connections}
    channels = []
    for destination in destinations:
        problems = []
        if destination in {"prom", "prom_import", "google_sheets"} and guest:
            problems.append(issue("account_required", "connection", "Для зовнішньої синхронізації потрібен зареєстрований акаунт"))
        if destination in {"prom", "prom_import", "prom_xlsx"}:
            if destination != "prom_xlsx" and not prom_configured:
                problems.append(issue("connection_missing", "connection", "Збережіть API-токен Prom у налаштуваннях"))
            if len(products) > 50:
                problems.append(issue("batch_limit", "selection", "PCM обмежує одну пряму синхронізацію Prom до 50 карток. Зменште вибірку"))
        if destination == "google_sheets":
            connection = by_destination.get(destination)
            if not connection or not connection.config.get("spreadsheet_id"):
                problems.append(issue("connection_missing", "connection", "Збережіть підключення Google Sheets"))
            if not sheets_ready:
                problems.append(issue("service_account_missing", "connection", "Налаштуйте Google service account на сервері"))
        channels.append({"destination": destination, "issues": problems, "valid": not problems})
    items = []
    for product in products:
        checks = []
        for destination in destinations:
            problems = inspect_product(product, destination)
            checks.append({"destination": destination, "issues": problems, "valid": not any(p["severity"] == "error" for p in problems)})
        items.append({"card_id": product["id"], "sku": product["sku"], "checks": checks})
    all_issues = [p for channel in channels for p in channel["issues"]] + [p for item in items for check in item["checks"] for p in check["issues"]]
    errors = sum(p["severity"] == "error" for p in all_issues)
    return {"valid": not errors, "local_only": True, "errors": errors,
            "warnings": sum(p["severity"] == "warning" for p in all_issues),
            "channels": channels, "items": items, "limits": {"selection": 500, "prom": 50}}
