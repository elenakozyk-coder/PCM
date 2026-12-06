from typing import Literal

from pydantic import Field, SecretStr, field_validator, model_validator

from app.schemas.saas import Input


def _validate_secret_token(value: SecretStr) -> SecretStr:
    raw = value.get_secret_value()
    if not raw.strip() or any(ord(character) < 33 or ord(character) == 127 for character in raw):
        raise ValueError("Ключ не може містити пробіли або керівні символи")
    return value


class IntegrationCredentialInput(Input):
    platform: Literal["rozetka", "shopify", "api_router"]
    token: SecretStr = Field(min_length=1, max_length=2000)

    @field_validator("token")
    @classmethod
    def valid_token(cls, value):
        return _validate_secret_token(value)


class OpenRouterConfigInput(Input):
    token: SecretStr | None = Field(default=None, min_length=1, max_length=2000)
    model: str | None = Field(
        default=None,
        min_length=1,
        max_length=150,
        pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$",
    )

    @field_validator("token")
    @classmethod
    def valid_token(cls, value):
        if value is None:
            return None
        return _validate_secret_token(value)

    @model_validator(mode="after")
    def require_token_or_model(self):
        if self.token is None and self.model is None:
            raise ValueError("Вкажіть API-ключ або модель OpenRouter")
        return self

