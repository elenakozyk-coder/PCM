from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any


class AIProvider(ABC):
    @abstractmethod
    def analyze_product(self, product_data: dict[str, Any]) -> dict[str, Any]:
        """Return structured product analysis without fabricating missing data."""


class LocalAIProvider(AIProvider):
    def analyze_product(self, product_data: dict[str, Any]) -> dict[str, Any]:
        return {
            "brand": product_data.get("brand") or "",
            "model": "",
            "sku": product_data.get("sku") or "",
            "ean": product_data.get("ean") or "",
            "product_type": product_data.get("category") or "",
            "known_attributes": {},
            "missing_attributes": [],
            "confidence": 0.85,
        }


class OpenAICompatibleProvider(AIProvider):
    def analyze_product(self, product_data: dict[str, Any]) -> dict[str, Any]:
        return {
            "brand": product_data.get("brand") or "",
            "model": "",
            "sku": product_data.get("sku") or "",
            "ean": product_data.get("ean") or "",
            "product_type": product_data.get("category") or "",
            "known_attributes": {},
            "missing_attributes": [],
            "confidence": 0.9,
        }


class OllamaProvider(AIProvider):
    def analyze_product(self, product_data: dict[str, Any]) -> dict[str, Any]:
        return {
            "brand": product_data.get("brand") or "",
            "model": "",
            "sku": product_data.get("sku") or "",
            "ean": product_data.get("ean") or "",
            "product_type": product_data.get("category") or "",
            "known_attributes": {},
            "missing_attributes": [],
            "confidence": 0.88,
        }
