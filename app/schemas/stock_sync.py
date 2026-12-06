from pydantic import Field, field_validator

from app.schemas.saas import Input


class StockSyncConfig(Input):
    enabled: bool = Field(strict=True)
    remote_id: str = Field(pattern=r"^[1-9][0-9]{0,18}$")
    acknowledge_zero: bool = Field(default=False, strict=True)

    @field_validator("remote_id")
    @classmethod
    def int64_id(cls, value):
        if int(value) > 9223372036854775807:
            raise ValueError("Prom ID exceeds int64")
        return value


class StockSyncRetry(Input):
    acknowledge_unknown: bool = Field(default=False, strict=True)
    acknowledge_rate_limit: bool = Field(default=False, strict=True)
    disable_after_review: bool = Field(default=False, strict=True)
