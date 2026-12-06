"""Normalize bytes/base64 or download a bounded public HTTPS photo safely."""
import asyncio
import base64
import binascii
import ipaddress
import socket
from urllib.parse import urlsplit

import aiohttp
from aiohttp.abc import AbstractResolver
from starlette.concurrency import run_in_threadpool

from app.services.ai.product_generation import GenerationError, MAX_IMAGE_BYTES, normalize_image
from app.services.security import fail


def public_address(value):
    address = ipaddress.ip_address(value.split("%")[0])
    return address.is_global and not address.is_multicast


class PublicResolver(AbstractResolver):
    """Return the validated addresses used for the actual socket connection.

    aiohttp connects these IPs directly, preserving TLS SNI for the hostname;
    there is no second DNS lookup between the check and the connection.
    """
    def __init__(self):
        self.resolver = aiohttp.resolver.DefaultResolver()

    async def resolve(self, host, port=0, family=socket.AF_INET):
        results = await self.resolver.resolve(host, port, family)
        if not results or any(not public_address(item["host"]) for item in results):
            fail(422, "Фото має бути на публічному HTTPS-сервері")
        return results

    async def close(self):
        await self.resolver.close()


async def download_image(url):
    try:
        parsed = urlsplit(url)
        if len(url) > 2000 or parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.port not in (None, 443):
            raise ValueError()
        try:
            address = ipaddress.ip_address(parsed.hostname)
        except ValueError:
            address = None
        # Literal IPs bypass the resolver in aiohttp; validate them here.
        if address and not public_address(str(address)):
            raise ValueError()
    except ValueError:
        fail(422, "Вкажіть публічний HTTPS URL фото без пароля та нестандартного порту")
    resolver = PublicResolver()
    try:
        async with aiohttp.TCPConnector(resolver=resolver, use_dns_cache=False) as connector:
            async with aiohttp.ClientSession(connector=connector, timeout=aiohttp.ClientTimeout(total=20), trust_env=False) as client:
                async with client.get(url, allow_redirects=False, headers={"Accept": "image/jpeg,image/png,image/webp"}) as response:
                    if response.status != 200:
                        fail(422, "Не вдалося завантажити фото. URL має відкривати файл напряму без перенаправлень")
                    if response.content_length and response.content_length > MAX_IMAGE_BYTES:
                        fail(413, "Фото перевищує 8 МіБ")
                    raw = bytearray()
                    async for chunk in response.content.iter_chunked(65536):
                        raw.extend(chunk)
                        if len(raw) > MAX_IMAGE_BYTES:
                            fail(413, "Фото перевищує 8 МіБ")
                    return bytes(raw)
    except (aiohttp.ClientError, asyncio.TimeoutError, OSError):
        fail(422, "Не вдалося отримати фото з HTTPS URL")
    finally:
        await resolver.close()


async def load_image(value: bytes | str):
    if isinstance(value, str) and value.startswith(("https://", "http://")):
        raw = await download_image(value)
    elif isinstance(value, str):
        if len(value) > (MAX_IMAGE_BYTES * 4 // 3) + 200:
            fail(413, "Фото перевищує 8 МіБ")
        encoded = value
        if value.startswith("data:"):
            prefix, separator, encoded = value.partition(",")
            if not separator or prefix not in {"data:image/jpeg;base64", "data:image/png;base64", "data:image/webp;base64"}:
                fail(422, "Очікується JPEG, PNG або WEBP у форматі base64")
        try:
            raw = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            fail(422, "Некоректні дані base64 фото")
    elif isinstance(value, bytes):
        raw = value
    else:
        fail(422, "Передайте фото як bytes, base64 або HTTPS URL")
    try:
        return await run_in_threadpool(normalize_image, raw)
    except GenerationError as cause:
        fail(cause.status, cause.message)
