"""Documented Prom stock fields only; content and publication status are omitted."""
import httpx

from app.services.prom_integration import PromError, PromIntegration, safe_message


def validate_remote(remote, remote_id, sku):
    if not isinstance(remote, dict) or type(remote.get("id")) is not int or remote["id"] != int(remote_id):
        raise PromError("Prom не підтвердив ID товару")
    if remote.get("sku") != sku:
        raise PromError("SKU у Prom не збігається зі складською прив’язкою")
    if remote.get("is_variation") is not False or remote.get("variation_base_id") is not None:
        raise PromError("Для різновидів Prom потрібна окрема перевірка успадкованої наявності; відправку зупинено")


def stock_payload(remote_id, quantity):
    if not isinstance(remote_id, str) or not remote_id.isascii() or not remote_id.isdecimal() or not 1 <= int(remote_id) <= 9223372036854775807:
        raise PromError("Некоректний ID Prom")
    if type(quantity) is not int or not 0 <= quantity <= 9223372036854775807:
        raise PromError("Некоректна доступна кількість")
    return {"id": int(remote_id), "quantity_in_stock": quantity, "in_stock": quantity > 0,
            "presence": "available" if quantity > 0 else "not_available"}


class PromStockIntegration(PromIntegration):
    async def read(self, remote_id, sku):
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False) as client:
            remote = (await self.request(client, "GET", "/products/" + str(remote_id))).get("product")
        validate_remote(remote, remote_id, sku)
        return remote

    async def write(self, remote_id, quantity):
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False) as client:
            result = await self.request(client, "POST", "/products/edit", json=[stock_payload(remote_id, quantity)])
        errors, processed = result.get("errors"), result.get("processed_ids")
        if not isinstance(errors, dict) or not isinstance(processed, list):
            raise PromError("Prom не підтвердив результат оновлення залишку", status="unknown")
        if str(remote_id) in errors:
            raise PromError(safe_message(errors[str(remote_id)], self.token))
        if any(type(value) is not int for value in processed) or int(remote_id) not in processed:
            raise PromError("Prom не підтвердив оновлення залишку цього SKU", status="unknown")
