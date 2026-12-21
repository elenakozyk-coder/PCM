"""Server-owned capabilities; every privileged route checks current membership."""
from fastapi import Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.saas import Membership, User, Workspace
from app.services.security import current_user, fail, ready_workspace
from app.services.plans import ROLE_MIGRATION

PERMISSIONS = {
    "owner": {
        "workspaces:delete", "billing:*", "team:*", "integrations:*",
        "products:*", "orders:*", "suppliers:*", "ai:*", "reports:*",
        "settings:*", "audit:*", "worker_portal:*", "inventory:*"
    },
    "admin": {
        "team:*", "integrations:*", "products:*", "orders:*",
        "suppliers:*", "ai:*", "reports:*", "settings:*", "audit:read",
        "worker_portal:manage", "inventory:*"
    },
    "manager": {
        "products:read", "products:write", "products:create", "products:images",
        "products:review", "products:export", "products:import", "products:seo",
        "products:translations", "products:pricing", "products:stock", "integrations:sync",
        "orders:read", "orders:write", "suppliers:*",
        "ai:*", "reports:read", "audit:read", "import:*", "export:*", "inventory:read", "inventory:write"
    },
    "content_editor": {
        "products:read", "products:write", "products:images",
        "products:seo", "products:translations"
    },
    "packer": {
        "orders:read", "orders:pack", "ttn:print", "labels:print",
        "products:read_basic", "products:stock", "inventory:read"
    },
    "worker": {
        "inventory:read", "products:write"
    },
    "viewer": {
        "products:read", "reports:read", "orders:read"
    },
}

ROLE_MIGRATION = {
    "boss": "owner",
    "manager": "manager",
}


def role_for(db, workspace, user):
    member = db.scalar(select(Membership).where(Membership.workspace_id == workspace.id, Membership.user_id == user.id))
    if not member:
        fail(404, "Робочий простір не знайдено")
    role = ROLE_MIGRATION.get(member.role, member.role)
    # Handle worker portal roles
    if member.worker_config and member.worker_config.get("portal_active") and role in ("packer", "viewer"):
        return role
    if role not in PERMISSIONS or (role == "owner") != (workspace.owner_id == user.id):
        fail(403, "Роль простору некоректна. Зверніться до власника")
    return role


def require_permission(db, workspace, user, permission):
    user_role = role_for(db, workspace, user)
    perms = PERMISSIONS.get(user_role, set())
    # Check wildcard permissions
    for perm in perms:
        if perm == permission or (perm.endswith("*") and permission.startswith(perm[:-1])):
            return
    fail(403, "Недостатньо прав для цієї дії")


def permitted_workspace(permission):
    def dependency(workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
        require_permission(db, workspace, user, permission)
        return workspace
    return dependency


write_workspace = permitted_workspace("products:write")
def create_workspace_product(workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    if role_for(db, workspace, user) != "worker":
        require_permission(db, workspace, user, "products:create")
    return workspace
review_workspace = permitted_workspace("products:review")
trash_workspace = permitted_workspace("products:trash")
export_workspace = permitted_workspace("products:export")
import_workspace = permitted_workspace("products:import")
audit_workspace = permitted_workspace("audit:read")
packer_workspace = permitted_workspace("orders:read")
