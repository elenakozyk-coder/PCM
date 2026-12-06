"""Durable read retries use timestamps, not sleeping HTTP requests."""
import secrets

READ_RETRY_DELAYS = (300, 600, 900)
MAX_AUTOMATIC_WAIT = 86400
TRANSIENT_HTTP = {429, 500, 502, 503, 504}


def read_retry_delay(failure_number, retry_after=None, *, jitter_seconds=30):
    if not 1 <= failure_number <= len(READ_RETRY_DELAYS):
        return None
    if retry_after is not None and retry_after > MAX_AUTOMATIC_WAIT:
        return None  # Require a human to resume; never violate a longer server cooldown.
    delay = max(READ_RETRY_DELAYS[failure_number - 1], retry_after or 0)
    return min(MAX_AUTOMATIC_WAIT, delay + secrets.randbelow(jitter_seconds + 1))
