"""Password inputs preserve whitespace; passwords never appear in response DTOs."""
import secrets
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, SecretStr, field_validator, model_validator


class LoginInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: EmailStr
    password: SecretStr = Field(min_length=8, max_length=72)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value):
        return str(value).lower()

    @field_validator("password")
    @classmethod
    def validate_password(cls, value):
        password = value.get_secret_value()
        try:
            byte_length = len(password.encode("utf-8"))
        except UnicodeError:
            raise ValueError("Некоректний пароль") from None
        if not 8 <= len(password) or byte_length > 72 or "\x00" in password or password.isspace():
            raise ValueError("Пароль: від 8 символів, до 72 байтів UTF-8")
        return value


class GoogleLinkInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: SecretStr | None = Field(default=None, min_length=8, max_length=72)

    @field_validator("password")
    @classmethod
    def validate_password(cls, value):
        return LoginInput.validate_password(value) if value is not None else None


class RegisterInput(LoginInput):
    confirm_password: SecretStr | None = Field(default=None, min_length=8, max_length=72)
    full_name: str = Field(min_length=2, max_length=120)
    company_name: str | None = Field(default=None, max_length=120)
    invite_code: str | None = Field(default=None, max_length=32)
    account_type: Literal["FOP", "Company"] = "FOP"
    workspace_name: str = Field(min_length=2, max_length=100)
    accepted_terms: Literal[True] = True

    @field_validator("confirm_password")
    @classmethod
    def validate_confirmation(cls, value):
        return cls.validate_password(value) if value is not None else None

    @field_validator("full_name", "workspace_name")
    @classmethod
    def clean_name(cls, value):
        if any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError("Ім’я містить некоректні символи")
        value = " ".join(value.split())
        if len(value) < 2:
            raise ValueError("Вкажіть щонайменше два символи")
        return value

    @model_validator(mode="after")
    def passwords_match(self):
        if self.confirm_password is not None and not secrets.compare_digest(self.password.get_secret_value().encode(), self.confirm_password.get_secret_value().encode()):
            raise ValueError("Паролі не збігаються")
        return self


class VerificationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str | None = Field(default=None, min_length=20, max_length=200)
    email: EmailStr | None = None
    code: str | None = Field(default=None, pattern=r"^[0-9]{6}$")
    sign_in: bool = True

    @model_validator(mode="after")
    def valid_method(self):
        if not self.token and not (self.email and self.code):
            raise ValueError("Вкажіть токен або email та шестизначний код")
        return self


class ResendVerificationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: EmailStr


class NewPasswordInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: SecretStr = Field(min_length=8, max_length=72)
    confirmation: SecretStr = Field(min_length=8, max_length=72)

    @field_validator("password", "confirmation")
    @classmethod
    def validate_password(cls, value):
        return LoginInput.validate_password(value)

    @model_validator(mode="after")
    def passwords_match(self):
        if not secrets.compare_digest(self.password.get_secret_value().encode(), self.confirmation.get_secret_value().encode()):
            raise ValueError("Паролі не збігаються")
        return self


class ResetPasswordInput(NewPasswordInput):
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


class SandboxIdentityInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    provider: Literal["google", "apple"]
    email: EmailStr
    name: str = Field(min_length=2, max_length=120)
    invite_code: str = Field(min_length=4, max_length=32)
