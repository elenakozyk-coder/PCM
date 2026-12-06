from typing import Literal

Severity = Literal["info", "warning", "critical", "security"]
LOCK_MESSAGE = "Suspicious activity detected. Awaiting Boss's confirmation."
REMOTE_CHANNELS = {"prom", "prom_api", "google_sheets"}


def event_severity(status, destination):
    if status == "security_locked":
        return "security"
    if status == "error" and destination in REMOTE_CHANNELS:
        return "critical"
    if status in {"error", "missing", "unknown", "interrupted"}:
        return "warning"
    return "info"


def http_severity(code):
    return "security" if code == 423 else "critical" if code >= 500 else "warning" if code >= 400 else "info"
