from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class LogFilters(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    q: str = Field(default="", max_length=200)
    status: Literal["all", "success", "attention", "pending", "error", "missing", "unknown", "interrupted"] = "all"
    destination: str = Field(default="", max_length=40, pattern=r"^[a-z0-9_]*$")
    date_from: date | None = None
    date_to: date | None = None
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=50, ge=1, le=100)

    @model_validator(mode="after")
    def validate_dates(self):
        if self.date_from and self.date_to and self.date_from > self.date_to:
            raise ValueError("Початкова дата має бути не пізніше кінцевої")
        return self


class LogEvent(BaseModel):
    id: str
    status: str
    tone: Literal["success", "attention", "pending"]
    severity: Literal["info", "warning", "critical", "security"] = "info"
    destination: str
    message: str
    created_at: datetime
    snapshot: dict[str, Any]


class LogCounts(BaseModel):
    total: int = 0
    success: int = 0
    attention: int = 0
    pending: int = 0


class LogPage(BaseModel):
    items: list[LogEvent]
    total: int
    offset: int
    limit: int
    counts: LogCounts
    export_limit: int
