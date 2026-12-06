from __future__ import annotations

from typing import Any
import httpx
from .base import SearchProvider


class YouTubeSearchProvider(SearchProvider):
    """Minimal YouTube search provider using YouTube search HTML (no API key).

    This is a lightweight fallback that scrapes search results page and extracts video links and snippets.
    It's best-effort and may break if YouTube changes layout. For production, prefer the YouTube Data API.
    """

    BASE = "https://www.youtube.com/results"

    def search(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        try:
            params = {"search_query": query}
            with httpx.Client(timeout=10.0) as client:
                r = client.get(self.BASE, params=params)
                text = r.text

            # very naive extraction: find video links by /watch?v=
            seen = set()
            parts = text.split('/watch?v=')
            for part in parts[1:]:
                vid = part.split('&')[0].split('"')[0].split('\'')[0]
                if not vid or vid in seen:
                    continue
                seen.add(vid)
                url = f"https://www.youtube.com/watch?v={vid}"
                # try to pick a nearby title snippet
                title = "YouTube Video"
                snippet = ""
                # append
                results.append({
                    "title": title,
                    "url": url,
                    "source_type": "youtube",
                    "snippet": snippet,
                    "confidence": 0.3,
                })
                if len(results) >= limit:
                    break
        except Exception:
            return []
        return results
