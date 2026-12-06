import asyncio
from datetime import UTC, datetime, timedelta
import hashlib
import logging

from sqlalchemy import delete, select
from starlette.concurrency import run_in_threadpool

from app.database.session import SessionLocal
from app.models.omnichannel import XmlFeed, XmlFeedImage
from app.models.saas import SyncLog, User, Workspace
from app.services import feed_builder, feed_cache
from app.services.saas_core import lock_workspace
from app.services.security import cipher


def process_one():
    now = datetime.utcnow().replace(tzinfo=None)
    with SessionLocal() as db:
        feed = db.scalar(select(XmlFeed).join(Workspace).where(XmlFeed.enabled.is_(True), XmlFeed.next_refresh_at <= now, Workspace.security_locked_at.is_(None))
            .order_by(XmlFeed.next_refresh_at, XmlFeed.id).limit(1))
        if not feed: return False
        workspace = db.get(Workspace, feed.workspace_id)
        lock_workspace(db, workspace, allow_locked=True); db.refresh(feed)
        if workspace.security_locked_at or not feed.enabled or feed.next_refresh_at > datetime.utcnow().replace(tzinfo=None): return True
        owner = db.get(User, workspace.owner_id)
        if not owner or not owner.is_active or owner.is_guest:
            feed.enabled = False; feed.message = "Простір більше не має активного власника"; db.commit(); return True
        try:
            token = cipher().decrypt(feed.token_encrypted.encode()).decode()
            body, summary, image_ids = feed_builder.build(db, workspace, feed, token, now)
            feed.body_gzip, feed.summary = body, summary
            db.execute(delete(XmlFeedImage).where(XmlFeedImage.feed_id == feed.id))
            for offset in range(0, len(image_ids), 500):
                db.execute(XmlFeedImage.__table__.insert(), [{"feed_id": feed.id, "source_id": source_id} for source_id in image_ids[offset:offset + 500]])
            feed.etag = hashlib.sha256(body).hexdigest()
            completed_at = datetime.utcnow().replace(tzinfo=None)
            feed.generated_at, feed.snapshot_revision = completed_at, feed.revision
            # This persisted deadline, not Redis TTL, enforces the hourly limit
            # after eviction, outages, restarts and concurrent worker processes.
            feed.next_refresh_at = completed_at + timedelta(hours=1)
            feed.message = "XML-знімок сформовано" if not summary["excluded"] else "XML сформовано; частина товарів потребує виправлення"
            db.add(SyncLog(workspace_id=workspace.id, destination="xml_" + feed.destination, status="missing" if summary["excluded"] else "success",
                severity="warning" if summary["excluded"] else "info", message=feed.message,
                snapshot={"feed_id": feed.id, "included": summary["included"], "excluded": summary["excluded"]}))
            db.commit()
            feed_cache.put(feed)
        except Exception as cause:
            db.rollback()
            lock_workspace(db, workspace, allow_locked=True); db.refresh(feed)
            feed.message = str(cause) if isinstance(cause, ValueError) else "Не вдалося оновити XML. Попередній знімок збережено"
            feed.next_refresh_at = max(datetime.utcnow().replace(tzinfo=None) + timedelta(minutes=5), feed.generated_at + timedelta(hours=1) if feed.generated_at else datetime.utcnow().replace(tzinfo=None))
            db.add(SyncLog(workspace_id=workspace.id, destination="xml_" + feed.destination, status="error", severity="warning", message=feed.message, snapshot={"feed_id": feed.id}))
            db.commit()
    return True


async def worker():
    while True:
        try:
            found = await run_in_threadpool(process_one)
            await asyncio.sleep(0.2 if found else 3)
        except asyncio.CancelledError: raise
        except Exception:
            logging.getLogger(__name__).warning("XML worker unavailable; snapshots retained")
            await asyncio.sleep(5)
