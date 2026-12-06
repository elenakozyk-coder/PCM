"""Redis accelerates immutable snapshots; database remains the durable clock."""
from functools import lru_cache
import redis

from app.config import settings


@lru_cache(maxsize=2)
def connection(url):
    return redis.Redis.from_url(url, socket_connect_timeout=0.3, socket_timeout=0.3, decode_responses=False)


def client():
    url = settings.redis_url.get_secret_value()
    return connection(url) if url else None


def key(feed):
    return "pcm:xml:v1:" + feed.id + ":" + str(feed.etag)


def get(feed):
    try:
        cache = client()
        return cache.get(key(feed)) if cache else None
    except (redis.RedisError, ValueError):
        return None


def put(feed):
    try:
        cache = client()
        if cache and feed.body_gzip:
            cache.set(key(feed), feed.body_gzip, ex=3600)
    except (redis.RedisError, ValueError):
        pass  # A cache outage cannot advance or reset the hourly schedule.


def available():
    try:
        cache = client()
        return bool(cache and cache.ping())
    except (redis.RedisError, ValueError):
        return False
