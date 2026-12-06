from collections.abc import Generator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import Query, Session, sessionmaker

from app.config import settings

engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    connect_args={"check_same_thread": False} if settings.database_url.startswith("sqlite") else {},
)
if settings.database_url.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def configure_sqlite(connection, record):
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("PRAGMA busy_timeout=5000")
SessionLocal = sessionmaker(autocommit=False, autoflush=False, expire_on_commit=False, bind=engine)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def pessimistic_lock(query: Query, session: Session) -> Query:
    """Apply dialect-appropriate pessimistic locking.
    
    PostgreSQL: uses FOR UPDATE SKIP LOCKED for high-concurrency safety.
    SQLite: FOR UPDATE is ignored; relies on SERIALIZABLE isolation or application-level locking.
    """
    if session.bind.dialect.name == "postgresql":
        return query.with_for_update(skip_locked=True)
    # SQLite: with_for_update() is a no-op. For local/dev, we accept
    # that strict concurrency safety requires PostgreSQL.
    return query
