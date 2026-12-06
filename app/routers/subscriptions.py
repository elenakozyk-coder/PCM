from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.saas import User, Workspace
from app.schemas.subscription import SubscriptionChange, SubscriptionHistoryItem, SubscriptionRead
from app.services.plans import catalogue
from app.services.security import current_user, ready_workspace, workspace_access
from app.services.subscriptions import change_subscription, history, summary

router = APIRouter(prefix="/api/v1", tags=["Subscriptions"])


@router.get("/plans")
def plans():
    return catalogue()


@router.get("/workspaces/{workspace_id}/subscription", response_model=SubscriptionRead)
def subscription(workspace: Workspace = Depends(workspace_access), user: User = Depends(current_user), db: Session = Depends(get_db)):
    return summary(db, workspace, user)


@router.put("/workspaces/{workspace_id}/subscription", response_model=SubscriptionRead)
def change_plan(payload: SubscriptionChange, workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    return change_subscription(db, workspace, user, payload)


@router.get("/workspaces/{workspace_id}/subscription/history", response_model=list[SubscriptionHistoryItem])
def subscription_history(workspace: Workspace = Depends(workspace_access), db: Session = Depends(get_db)):
    return history(db, workspace.id)
