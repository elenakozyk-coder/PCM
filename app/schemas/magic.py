from decimal import Decimal
from typing import Literal

from pydantic import Field, StrictStr, field_validator, model_validator

from app.schemas.saas import CardInput, Input
from app.schemas.product_documents import Translation


class EditorDraft(CardInput):
    sku: str = Field(default="", max_length=100)
    title: str = Field(default="", max_length=60)


class MagicInput(Input):
    request_key: str = Field(min_length=16, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    draft: EditorDraft
    asset_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    card_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    version: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def source(self):
        if not self.asset_id and not self.card_id:
            raise ValueError("Завантажте фото для AI")
        if self.card_id and self.version is None:
            raise ValueError("Потрібна актуальна версія товару")
        return self


class TicketPackInput(Input):
    quantity: Literal[100, 500, 1000]
    request_key: str = Field(min_length=16, max_length=64)


class ExtractedAttribute(Input):
    key: StrictStr = Field(min_length=1, max_length=80)
    value: StrictStr = Field(min_length=1, max_length=300)


class BilingualDescription(Input):
    uk: Translation
    ru: Translation


class ExtractedProduct(Input):
    title: str = Field(min_length=1, max_length=60)
    category: str = Field(min_length=1, max_length=150)
    attributes: list[ExtractedAttribute] = Field(max_length=40)
    translations: BilingualDescription
    seo_tags: list[StrictStr] = Field(min_length=1, max_length=30)
    price_estimate: Decimal | None = Field(ge=0, max_digits=14, decimal_places=2)
    warnings: list[StrictStr] = Field(max_length=10)

    @field_validator("price_estimate", mode="before")
    @classmethod
    def no_bool_price(cls, value):
        if isinstance(value, bool):
            raise ValueError("Ціна має бути числом")
        return value

    @model_validator(mode="after")
    def bounded(self):
        if any(len(value) > 300 for value in self.warnings):
            raise ValueError("Попередження надто довге")
        if not all(translation.title and translation.description for translation in (self.translations.uk, self.translations.ru)):
            raise ValueError("Потрібні описи обома мовами")
        if any(len(translation.description) > 6000 for translation in (self.translations.uk, self.translations.ru)):
            raise ValueError("Опис надто довгий")
        return self


class ExtractionResult(Input):
    outcome: Literal["product", "out_of_domain", "unrecognized_product"]
    product: ExtractedProduct | None

    @model_validator(mode="after")
    def consistent(self):
        if (self.outcome == "product") != (self.product is not None):
            raise ValueError("Суперечливий результат AI")
        return self
