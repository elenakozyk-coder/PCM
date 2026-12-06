from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol

from app.schemas.universal_product import UniversalProduct


class ExportError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class ExportResult:
    destination: str
    content: bytes | None = None
    filename: str | None = None
    media_type: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


class ExportAdapter(Protocol):
    async def export(self, product: UniversalProduct) -> ExportResult: ...


class ExportService:
    """Select a configured strategy without knowing any destination's schema."""

    def __init__(self, adapters: dict[str, ExportAdapter]):
        self._adapters = dict(adapters)

    @property
    def destinations(self) -> tuple[str, ...]:
        return tuple(self._adapters)

    async def export(self, product: UniversalProduct, destination: str) -> ExportResult:
        adapter = self._adapters.get(destination)
        if adapter is None:
            raise ExportError("UNKNOWN_DESTINATION", "Export destination is not configured")
        return await adapter.export(product)
