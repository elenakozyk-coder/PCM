"""Transactional conversion of legacy envelopes; never expose credential values."""
from cryptography.fernet import InvalidToken
from sqlalchemy import select

from app.models.engagement import SecurityIncident, SecurityNotification, WorkspaceProtection
from app.models.omnichannel import XmlFeed
from app.models.saas import Connection, Workspace
from app.services.secret_cipher import PREFIX
from app.services.security import cipher
from app.services.product_lifecycle import record_audit

FIELDS = (
    (Workspace, "prom_api_token_encrypted"), (Connection, "secret"),
    (WorkspaceProtection, "totp_secret_encrypted"),
    (WorkspaceProtection, "pending_secret_encrypted"),
    (SecurityNotification, "payload_encrypted"), (XmlFeed, "token_encrypted"),
)


def rotate(db, *, apply=False):
    encryption = cipher()
    result = {"checked": 0, "current": 0, "legacy": 0, "rotated": 0}
    workspaces = set()
    try:
        for model, field in FIELDS:
            for row in db.scalars(select(model).where(getattr(model, field).is_not(None))):
                value = getattr(row, field)
                if not value:
                    continue
                plaintext = encryption.decrypt(value.encode())
                result["checked"] += 1
                if value.encode().startswith(PREFIX):
                    result["current"] += 1
                    continue
                result["legacy"] += 1
                if apply:
                    replacement = encryption.encrypt(plaintext)
                    if encryption.decrypt(replacement) != plaintext:
                        raise InvalidToken()
                    setattr(row, field, replacement.decode())
                    if model is SecurityNotification:
                        workspace_id = db.scalar(select(SecurityIncident.workspace_id).where(SecurityIncident.id == row.incident_id))
                        if not workspace_id:
                            raise RuntimeError("Notification has no workspace; no credentials were changed")
                    else:
                        workspace_id = row.id if model is Workspace else row.workspace_id
                    workspaces.add(workspace_id)
                    result["rotated"] += 1
        if apply:
            for workspace_id in workspaces:
                record_audit(db, workspace_id, "credentials", workspace_id, "encryption_upgraded",
                             {"algorithm": {"after": "AES-256-GCM"}})
            db.commit()
        else:
            db.rollback()
        return result
    except (InvalidToken, ValueError, UnicodeError):
        db.rollback()
        raise RuntimeError("Stored secret cannot be decrypted; no credentials were changed") from None
    except Exception:
        db.rollback()
        raise
