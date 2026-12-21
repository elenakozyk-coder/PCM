from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.models.saas import RateBucket
from app.services.security import digest


def login_attempt(db, email):
    now = datetime.now(UTC).replace(tzinfo=None)
    key = digest("password-failures:" + email)
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
    db.execute(insert(RateBucket).values(id=key, count=0, reset_at=now)
               .on_conflict_do_nothing(index_elements=[RateBucket.id]))
    row = db.get(RateBucket, key, with_for_update=True)
    if row.reset_at <= now:
        row.count = 0
        row.reset_at = now + timedelta(minutes=15)
    if row.count >= 5:
        until = row.reset_at
        db.rollback()
        locked(until)
    return row


def failed_login(db, row):
    row.count += 1
    if row.count >= 5:
        until = datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=5)
        row.reset_at = until
        db.commit()
        locked(until)
    db.commit()


def locked(until):
    raise HTTPException(429, detail={
        "message": "Забагато невдалих спроб входу",
        "locked_until": until.replace(tzinfo=UTC).isoformat(),
    })
