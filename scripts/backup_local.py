"""Create a consistent SQLite backup before a local schema upgrade."""
from datetime import UTC, datetime
from pathlib import Path
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.config import PROJECT_ROOT, settings
from sqlalchemy.engine import make_url

url = make_url(settings.database_url)
if url.drivername.startswith("sqlite") and url.database and Path(url.database).is_file():
    destination = PROJECT_ROOT / ".runtime" / ("catalog-backup-" + datetime.now(UTC).replace(tzinfo=None).strftime("%Y%m%d-%H%M%S") + ".db")
    destination.parent.mkdir(exist_ok=True)
    with sqlite3.connect(url.database) as source, sqlite3.connect(destination) as target:
        source.backup(target)
    print("SQLite backup created in .runtime")
else:
    print("No local SQLite file to back up")
