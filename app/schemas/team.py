from typing import Literal

from pydantic import EmailStr, Field, SecretStr, field_validator

from app.schemas.saas import Input
from app.schemas.auth import LoginInput

TeamRole = Literal["owner", "admin", "manager", "content_editor", "packer", "worker", "viewer"]


class InviteInput(Input):
    email: EmailStr
    role: TeamRole

    @field_validator("email")
    @classmethod
    def canonical_email(cls, value):
        return str(value).lower()


class AcceptInvitation(Input):
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


class JoinInvitation(AcceptInvitation):
    name: str = Field(min_length=2, max_length=120)
    password: SecretStr = Field(min_length=8, max_length=72)

    @field_validator("password")
    @classmethod
    def valid_password(cls, value):
        return LoginInput.validate_password(value)


class RoleChange(Input):
    role: TeamRole
    expected_role: TeamRole


class SeatRequestInput(Input):
    role: TeamRole
    quantity: int = Field(ge=1, le=100, strict=True)
    request_key: str = Field(min_length=16, max_length=64)
