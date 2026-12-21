from typing import Annotated, Literal

from pydantic import Field, field_validator

from app.schemas.generation import clean
from app.schemas.saas import Input

AppRoute = Literal[
    "products",
    "inventory",
    "billing",
    "library",
    "settings",
    "logs",
    "achievements",
]


class CopilotInput(Input):
    message: str = Field(min_length=1, max_length=2000)
    current_route: AppRoute = "products"
    local_only: bool = False

    @field_validator("message", mode="before")
    @classmethod
    def clean_message(cls, value):
        return clean(value) if isinstance(value, str) else value


class Action(Input):
    source: Literal["local", "claude"]


class NavigateAction(Action):
    action: Literal["navigate"]
    route: AppRoute


class WorkspaceAction(Action):
    action: Literal["open_workspace"]


class ReplyAction(Action):
    action: Literal["reply"]
    message: str = Field(min_length=1, max_length=4000)

    @field_validator("message", mode="before")
    @classmethod
    def clean_message(cls, value):
        return clean(value) if isinstance(value, str) else value


CopilotResponse = Annotated[NavigateAction | WorkspaceAction | ReplyAction, Field(discriminator="action")]


class CopilotCapabilities(Input):
    mode: Literal["local", "claude"]
    reason: Literal["missing_key", "retired_model", "access_disabled"] | None
    message: str
    can_create_workspace: bool
    routes: list[AppRoute]
