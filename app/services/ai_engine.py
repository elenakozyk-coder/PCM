from __future__ import annotations

from typing import Any, Generator
import time
import json
import os
import base64
import re

import httpx
try:
    import openai
except Exception:
    openai = None

from app.services.search.base import DemoSearchProvider
from app.services.search.web_search import DuckDuckGoSearchProvider
from app.services.search.youtube_search import YouTubeSearchProvider


def _prioritize_results(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    priority_map = {
        "manufacturer": 1,
        "pdf": 2,
        "distributor": 3,
        "large_store": 4,
        "marketplace": 5,
        "other": 6,
    }

    def classify(r: dict[str, Any]) -> str:
        url = r.get("url", "")
        if url.endswith('.pdf'):
            return "pdf"
        host = url.split('/')[2] if '//' in url else url
        host = host.lower()
        if any(x in host for x in ["amazon.", "aliexpress.", "rozetka.", "epicentr", "prom."]):
            return "marketplace"
        if any(x in host for x in ["manufact", "official", "prod", "brand"]):
            return "manufacturer"
        if any(x in host for x in ["distrib", "distributor", "wholesale"]):
            return "distributor"
        if any(x in host for x in ["shop", "store", "shopify", "bestbuy"]):
            return "large_store"
        return "other"

    for r in results:
        r["_class"] = classify(r)
        r["_priority"] = priority_map.get(r["_class"], 99)

    return sorted(results, key=lambda x: x["_priority"]) if results else []


class AiEngine:
    def __init__(self, ai_provider=None, search_provider=None):
        self.ai = ai_provider
        self.search = search_provider or DuckDuckGoSearchProvider()
        self.yt = YouTubeSearchProvider()

        key = os.getenv("OPENAI_API_KEY")
        if key and openai is not None:
            openai.api_key = key

    def _call_openai_extract(self, sources: list[dict[str, Any]], prompt_extra: str | None = None) -> dict[str, Any]:
        if not os.getenv("OPENAI_API_KEY") or openai is None:
            return {"extracted": [], "note": "no_openai_key"}

        snippets = []
        for s in sources:
            title = s.get("title") or ""
            snippet = s.get("snippet") or ""
            url = s.get("url") or ""
            snippets.append(f"TITLE: {title}\nSNIPPET: {snippet}\nURL: {url}\n")

        system = (
            "You are a factual extractor. Given web search results, extract only factual product attributes. "
            "Do NOT invent any value. If a value cannot be found, set it to null. Return JSON matching the marketplace schema:"
            " {name, description, price, images (list), attributes: {key: {value, source, confidence}}, category}."
        )
        if prompt_extra:
            system += " " + prompt_extra

        user = "\n\n".join(snippets)

        try:
            resp = openai.ChatCompletion.create(
                model="gpt-4o",
                messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
                max_tokens=800,
                temperature=0.0,
            )
            content = resp["choices"][0]["message"]["content"]
            m = re.search(r"\{[\s\S]*\}", content)
            if m:
                data = json.loads(m.group(0))
                return data
            return {"raw": content}
        except Exception as exc:
            return {"error": str(exc)}

    def process(self, image_bytes: bytes | None = None, text: str | None = None) -> Generator[dict[str, Any], None, None]:
        yield {"type": "status", "payload": "Received input, starting analysis..."}
        time.sleep(0.1)

        vision_result: dict[str, Any] = {}
        if image_bytes:
            yield {"type": "status", "payload": "Analyzing image with vision model..."}
            b64 = base64.b64encode(image_bytes).decode('ascii')
            if os.getenv("OPENAI_API_KEY") and openai is not None:
                try:
                    prompt = (
                        "Analyze the following image (base64). Provide probable brand, model, sku, ean, product_type if visible. "
                        "Be conservative and do NOT invent values — mark unknowns as null. Return a JSON object.\nIMAGE_BASE64:\n" + b64[:800]
                    )
                    resp = openai.ChatCompletion.create(
                        model="gpt-4o",
                        messages=[{"role": "system", "content": "You are an assistant that describes images conservatively."}, {"role": "user", "content": prompt}],
                        max_tokens=300,
                        temperature=0.0,
                    )
                    content = resp["choices"][0]["message"]["content"]
                    m = re.search(r"\{[\s\S]*\}", content)
                    if m:
                        vision_result = json.loads(m.group(0))
                    else:
                        vision_result = {"note": "no_json_from_vision"}
                except Exception as exc:
                    yield {"type": "error", "payload": f"Vision model error: {exc}"}
                    vision_result = {}
            else:
                if self.ai:
                    vision_result = self.ai.analyze_product({"brand": "", "sku": "", "ean": "", "category": ""})
                else:
                    vision_result = {}

            yield {"type": "vision", "payload": vision_result}
        else:
            yield {"type": "status", "payload": "No image provided, skipping vision."}

        if text:
            yield {"type": "status", "payload": f"Description: {text[:200]}"}

        queries = []
        if text:
            queries.append(text)
        if vision_result.get("brand"):
            q = " ".join(filter(None, [vision_result.get("brand"), vision_result.get("model") or ""]))
            if q:
                queries.append(q)
        if not queries:
            queries.append(text or "product")

        main_query = queries[0]
        yield {"type": "status", "payload": f"Searching web for: {main_query}"}
        web_results = []
        try:
            web_results = self.search.search(main_query, limit=10)
        except Exception:
            web_results = []
        yield {"type": "search_results", "payload": web_results}

        yield {"type": "status", "payload": f"Searching YouTube for: {main_query}"}
        yt_results = []
        try:
            yt_results = self.yt.search(main_query, limit=5)
        except Exception:
            yt_results = []
        yield {"type": "youtube_results", "payload": yt_results}

        combined = (web_results or []) + (yt_results or [])
        prioritized = _prioritize_results(combined)
        yield {"type": "priority", "payload": prioritized}

        yield {"type": "status", "payload": "Extracting facts and composing marketplace JSON (via OpenAI)"}
        extracted = self._call_openai_extract(prioritized)
        yield {"type": "marketplace", "payload": extracted}

        yield {"type": "status", "payload": "Processing complete."}
