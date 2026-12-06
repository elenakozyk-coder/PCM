from typing import Annotated

from pydantic import Field, model_validator

from app.schemas.saas import Selection


class ReviewSelection(Selection):
    versions: dict[str, Annotated[int, Field(strict=True, ge=1)]] = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def complete_versions(self):
        if set(self.versions) != set(self.card_ids):
            raise ValueError("Вкажіть версію кожної вибраної картки й лише вибраних карток")
        return self
