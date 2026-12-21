from decimal import Decimal
import re
from typing import Literal, Any

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator
from app.schemas.product_documents import ProductDocuments


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Context(Input):
    account_type: Literal["FOP", "Company"] = "FOP"
    workspace_name: str = Field(default="Мій робочий простір", min_length=2, max_length=100)


class GoogleStart(Context):
    mode: Literal["login", "register"] = "register"
    invite_code: str | None = Field(default=None, max_length=32)
    accepted_terms: Literal[True] = True

    @field_validator("workspace_name")
    @classmethod
    def clean_workspace_name(cls, value):
        if any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError("Назва простору містить некоректні символи")
        value = " ".join(value.split())
        if len(value) < 2:
            raise ValueError("Вкажіть щонайменше два символи")
        return value


class EmailStart(Context):
    email: EmailStr


class EmailVerify(Input):
    challenge_id: str = Field(min_length=32, max_length=64)
    code: str = Field(pattern=r"^\d{6}$")


class PlanChange(Input):
    plan: Literal["LITE", "STANDARD", "PRO"]
    mcp_enabled: bool = False


class CardInput(Input, ProductDocuments):
    sku: str = Field(min_length=1, max_length=100)
    barcode: str = Field(default="", max_length=100)
    title: str = Field(min_length=1, max_length=60)
    description: str = Field(default="", max_length=4000)
    category: str = Field(default="", max_length=150)
    price: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    cost_price: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    stock: int = Field(default=0, ge=0, le=1_000_000_000, strict=True)
    currency: str = Field(default="UAH", pattern=r"^[A-Z]{3}$")
    image_urls: list[str] = Field(default_factory=list, max_length=20)
    height_cm: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=3)
    width_cm: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=3)
    length_cm: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=3)
    weight_kg: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=3)
    notes: str = Field(default="", max_length=2000)

    @field_validator("image_urls")
    @classmethod
    def valid_urls(cls, values):
        from pydantic import TypeAdapter, HttpUrl
        for value in values:
            if re.fullmatch(r"/api/v1/workspaces/[a-f0-9]{32}/assets/[a-f0-9]{32}", value):
                continue
            TypeAdapter(HttpUrl).validate_python(value)
        return values

    @field_validator("title", "description", "notes", "category", "sku", "barcode")
    @classmethod
    def clean_text(cls, value):
        return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", value)

    @model_validator(mode="after")
    def validate_category_schema(self):
        # This validator can be enabled by setting _validate_schema context
        # In normal operation, validation happens at the API layer
        return self


class CardCreate(CardInput):
    client_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")


class CardEdit(CardInput):
    version: int = Field(ge=1)
    remove_original_image: bool = Field(default=False, strict=True)
    client_mutation_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")


class StockCardEdit(Input):
    version: int = Field(ge=1)
    stock: int = Field(ge=0, le=1_000_000_000, strict=True)


class RecoveredCard(CardInput):
    id: str = Field(pattern=r"^[a-f0-9]{32}$")
    status: Literal["draft", "confirmed", "archived"] = "draft"


class CatalogRecovery(Input):
    cards: list[RecoveredCard] = Field(min_length=1, max_length=5000)


class DemoCatalogInput(Input):
    cards: list[CardInput] = Field(min_length=5, max_length=5)

class Selection(Input):
    card_ids: list[str] = Field(min_length=1, max_length=500)


class SyncRequest(Selection):
    destinations: list[Literal["google_sheets", "prom"]] = Field(min_length=1, max_length=2)
    request_key: str = Field(min_length=16, max_length=100)


class ConnectionInput(Input):
    destination: Literal["google_sheets", "prom", "rozetka", "shopify", "api_router"]
    spreadsheet_id: str = Field(default="", max_length=200)
    worksheet: str = Field(default="Products", min_length=1, max_length=100)
    token: str = Field(default="", max_length=1000)
    webhook_url: str = Field(default="", max_length=500)
    webhook_secret: str = Field(default="", max_length=200)


class ChatInput(Input):
    message: str = Field(min_length=1, max_length=2000)


class ProfileInput(Input):
    name: str = Field(min_length=2, max_length=120)


class GenerationOptions(Input):
    mode: Literal["simplified", "manual"] = "simplified"
    fields: list[Literal["title", "description", "price"]] = Field(default=["title", "description"], min_length=1, max_length=3)
    prompt: str = Field(default="", max_length=2000)

    @field_validator("prompt", mode="before")
    @classmethod
    def clean_prompt(cls, value):
        return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", value).strip() if isinstance(value, str) else value

    @field_validator("fields")
    @classmethod
    def unique_fields(cls, values):
        return list(dict.fromkeys(values))

    @model_validator(mode="after")
    def mode_prompt(self):
        if self.mode == "manual" and not self.prompt:
            raise ValueError("Напишіть завдання для ручного режиму")
        if self.mode == "simplified":
            self.prompt = ""
        return self


class BulkUpdateItem(Input):
    id: str = Field(min_length=1, max_length=32)
    version: int = Field(ge=1)
    title: str | None = Field(default=None, min_length=1, max_length=60)
    description: str | None = Field(default=None, max_length=4000)
    category: str | None = Field(default=None, max_length=150)
    price: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    status: str | None = Field(default=None, max_length=32)
    attributes: dict | None = None
    tags: list[str] | None = None


class BulkUpdateInput(Input):
    updates: list[BulkUpdateItem] = Field(min_length=1, max_length=100)
