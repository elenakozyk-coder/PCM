from typing import Literal

from pydantic import Field, SecretStr, field_validator
from app.schemas.saas import Input


class PromTokenInput(Input):
    prom_api_token: SecretStr

    @field_validator("prom_api_token", mode="before")
    @classmethod
    def validate_token(cls, value):
        raw = value.get_secret_value() if isinstance(value, SecretStr) else value
        if not isinstance(raw, str) or not 1 <= len(raw.strip()) <= 1000 or any(ord(char) < 33 or ord(char) > 126 for char in raw.strip()):
            raise ValueError("Вкажіть токен без пробілів і керівних символів")
        return SecretStr(raw.strip())


class PromSyncInput(Input):
    card_ids: list[str] = Field(min_length=1, max_length=50)
    request_key: str = Field(min_length=16, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    prom_ids: dict[str, str] = Field(default_factory=dict, max_length=50)

    @field_validator("prom_ids")
    @classmethod
    def valid_ids(cls, value):
        if any(not item.isascii() or not item.isdecimal() or not 1 <= int(item) <= 9223372036854775807 for item in value.values()):
            raise ValueError("ID Prom має бути додатним цілим числом")
        return value


class PromItemResult(Input):
    card_id: str
    sku: str
    status: Literal["success", "error", "unknown"]
    message: str
    prom_product_id: str | None = None
    http_status: int | None = None
    retry_after: int | None = None


class PromSyncResult(Input):
    run_id: str
    status: Literal["running", "success", "partial", "error", "unknown"]
    items: list[PromItemResult]
    synced_fields: list[str] = ["name", "description", "price"]
    unchanged_fields: list[str] = ["sku", "images"]
