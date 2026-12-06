from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator


class CheckoutInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sku: Literal[
        "plan_START", "plan_GROWTH", "plan_SCALE",
        "plan_LITE", "plan_STANDARD", "plan_PRO",
        "addon_TTN",
        "tickets_100", "tickets_500", "tickets_1000",
        "seat_manager", "seat_worker", "seat_packer"
    ]
    quantity: int = Field(default=1, strict=True, ge=1, le=100)
    request_key: str = Field(min_length=16, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")

    @model_validator(mode="after")
    def quantities(self):
        if self.sku == "seat_worker": self.sku = "seat_packer"
        if not self.sku.startswith("seat_") and not self.sku.startswith("addon_") and self.quantity != 1:
            raise ValueError("Plans, addons, and ticket packs require quantity=1")
        return self
