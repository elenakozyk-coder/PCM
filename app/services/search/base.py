from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any


class SearchProvider(ABC):
    @abstractmethod
    def search(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        """Return web search results with source metadata."""


class DemoSearchProvider(SearchProvider):
    def search(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        return [
            {
                "title": "Manufacturer reference",
                "url": "https://example.com/source",
                "source_type": "manufacturer",
                "snippet": "No direct evidence in demo mode. This is a placeholder result.",
                "confidence": 0.0,
            }
        ][:limit]
