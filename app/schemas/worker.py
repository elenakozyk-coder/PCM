"""Worker Portal Pydantic schemas."""
from typing import Literal
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, SecretStr, field_validator


class WorkerLoginInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    login: str = Field(min_length=1, max_length=320, validation_alias=AliasChoices("login", "email"))
    password: SecretStr = Field(min_length=4, max_length=72)
    workspace_id: str | None = Field(default=None, min_length=1, max_length=32)

    @field_validator("password")
    @classmethod
    def bounded_password(cls, value):
        if len(value.get_secret_value().encode("utf-8")) > 72 or "\x00" in value.get_secret_value():
            raise ValueError("Пароль має містити до 72 байтів UTF-8")
        return value


class WorkerOrderPack(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items_packed: list[dict]  # [{"product_id": "...", "quantity": 1}]


class WorkerTTNRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    carrier: Literal["nova_poshta", "ukrposhta", "meest"]
    warehouse_id: str = Field(default="", max_length=32)


class WorkerLabelsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    format: Literal["thermal_4x6", "thermal_4x3", "a4_pdf", "zpl"] = "thermal_4x6"
    count: int = Field(default=1, ge=1, le=100)
