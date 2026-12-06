from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class CategorySchemaBase(BaseModel):
    category: str = Field(min_length=1, max_length=150)
    schema_data: dict[str, Any] = Field(alias='schema_json')
    marketplace_map: dict[str, Any] = Field(default_factory=dict)


class CategorySchemaCreate(CategorySchemaBase):
    pass


class CategorySchemaUpdate(BaseModel):
    schema_data: dict[str, Any] | None = Field(default=None, alias='schema_json')
    marketplace_map: dict[str, Any] | None = None
    is_active: bool | None = None


class CategorySchemaRead(CategorySchemaBase):
    id: str
    workspace_id: str
    version: int
    is_active: bool
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class CategorySchemaValidateRequest(BaseModel):
    category: str = Field(min_length=1, max_length=150)
    payload: dict[str, Any] = Field(...)
    marketplace: str | None = Field(default=None, max_length=32)


class ValidationErrorDetail(BaseModel):
    field: str
    message: str
    marketplace: str | None = None
    severity: str = Field(pattern="^(error|warning)$")


class MarketplaceReadiness(BaseModel):
    status: str = Field(pattern="^(ready|missing_fields|invalid|not_enabled)$")
    missing_fields: list[str] = Field(default_factory=list)
    invalid_fields: list[str] = Field(default_factory=list)


class CategorySchemaValidateResponse(BaseModel):
    valid: bool
    errors: list[ValidationErrorDetail] = Field(default_factory=list)
    warnings: list[ValidationErrorDetail] = Field(default_factory=list)
    marketplace_readiness: dict[str, MarketplaceReadiness] = Field(default_factory=dict)


class CategorySchemaSuggestResponse(BaseModel):
    categories: list[str]