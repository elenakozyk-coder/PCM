"""Capability URLs must not disclose their bearer token in Uvicorn access logs."""
import logging
import re

PATTERN = re.compile(r"(/public/feeds/[^/?\s]+/)[^/?\s]+?(?=\.xml|/images/)")
BILLING_PATTERN = re.compile(r"(/api/v1/billing/monobank/[^/?\s]+/)[^/?\s]+")


class FeedAccessFilter(logging.Filter):
    def filter(self, record):
        if isinstance(record.args, tuple) and len(record.args) >= 3:
            values = list(record.args)
            if isinstance(values[2], str):
                values[2] = BILLING_PATTERN.sub(r"\1[REDACTED]", PATTERN.sub(r"\1[REDACTED]", values[2]))
            record.args = tuple(values)
        return True


def install():
    logger = logging.getLogger("uvicorn.access")
    if not any(isinstance(item, FeedAccessFilter) for item in logger.filters):
        logger.addFilter(FeedAccessFilter())
