import logging

from cryptography.exceptions import InvalidTag
from cryptography.fernet import InvalidToken
from sqlalchemy import select, update

from app.models.saas import Card, Connection, ExportRun, Workspace
from app.services.security import cipher, fail

logger = logging.getLogger(__name__)


def encrypted_token(db, workspace: Workspace) -> str | None:
    if workspace.prom_api_token_encrypted:
        return workspace.prom_api_token_encrypted
    connection = db.scalar(select(Connection).where(Connection.workspace_id == workspace.id, Connection.destination == "prom"))
    return connection.secret if connection else None


def read_token(db, workspace: Workspace) -> str:
    stored = encrypted_token(db, workspace)
    if not stored:
        fail(409, "Збережіть API-токен Prom у налаштуваннях або в панелі експорту")
    try:
        return cipher().decrypt(stored.encode()).decode()
    except (InvalidTag, InvalidToken):
        logger.error(
            "Prom token decryption failed: AEAD tag or key mismatch",
            extra={"workspace_id": workspace.id},
        )
        fail(409, "Повторно збережіть токен Prom: ключ шифрування змінився")


def save_token(db, workspace: Workspace, token: str):
    from app.services.saas_core import lock_workspace
    lock_workspace(db, workspace)
    if db.scalar(select(ExportRun.id).where(ExportRun.workspace_id == workspace.id, ExportRun.status == "running", ExportRun.request_key.like("prom-api:%"))):
        fail(409, "Дочекайтеся завершення синхронізації Prom API перед заміною токена")
    from app.models.stock_sync import StockSyncTarget
    if db.scalar(select(StockSyncTarget.id).where(StockSyncTarget.workspace_id == workspace.id, StockSyncTarget.status.in_(["reading", "sending"])).limit(1)):
        fail(409, "Дочекайтеся завершення синхронізації залишку перед заміною токена")
    previous = encrypted_token(db, workspace)
    try:
        changed = not previous or cipher().decrypt(previous.encode()).decode() != token
    except (InvalidTag, InvalidToken):
        logger.error(
            "Previous Prom token could not be decrypted during rotation check",
            extra={"workspace_id": workspace.id},
        )
        changed = True
    workspace.prom_api_token_encrypted = cipher().encrypt(token.encode()).decode()
    connection = db.scalar(select(Connection).where(Connection.workspace_id == workspace.id, Connection.destination == "prom"))
    if not connection:
        connection = Connection(workspace_id=workspace.id, destination="prom")
        db.add(connection)
    connection.secret = None  # One canonical copy; legacy YML uses the workspace ciphertext.
    if changed:
        for card in db.scalars(select(Card).where(Card.workspace_id == workspace.id, Card.prom_product_id.is_not(None)).execution_options(include_deleted=True)):
            card.prom_product_id = None
