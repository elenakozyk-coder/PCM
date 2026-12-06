from typing import Literal

from pydantic import Field, field_validator

from app.schemas.saas import Selection

Destination = Literal["xlsx", "csv", "google_sheets", "prom", "prom_import", "prom_xlsx"]


class ExportValidationInput(Selection):
    destinations: list[Destination] = Field(min_length=1, max_length=6)

    @field_validator("destinations")
    @classmethod
    def unique(cls, values):
        return list(dict.fromkeys(values))
