from fastapi import APIRouter, Depends
from pydantic import StrictBool
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.engagement import ActivityCounter, EarnedAchievement, UserPreferences
from app.models.saas import Membership, User, Workspace
from app.schemas.saas import Input
from app.services.achievements import CATALOGUE, insert_for
from app.services.security import current_user, ready_workspace

router = APIRouter(prefix="/api/v1", tags=["PCM achievements and privacy"])


def preferences(db, user):
    stored = db.get(UserPreferences, user.id)
    return {"leaderboard_opt_in": stored.leaderboard_opt_in if stored else False, "mascot_enabled": stored.mascot_enabled if stored else True}


class PreferenceInput(Input):
    leaderboard_opt_in: StrictBool | None = None
    mascot_enabled: StrictBool | None = None


@router.patch("/preferences")
def change_preferences(payload: PreferenceInput, user: User = Depends(current_user), db: Session = Depends(get_db)):
    # Atomic partial upsert preserves independent edits from multiple tabs on both databases.
    changes = {key: value for key, value in payload.model_dump(exclude_unset=True).items() if value is not None}
    statement = insert_for(db.connection(), UserPreferences).values({"user_id": user.id, "leaderboard_opt_in": False, "mascot_enabled": True, **changes})
    statement = statement.on_conflict_do_update(index_elements=["user_id"], set_=changes or {"user_id": user.id}).returning(UserPreferences.leaderboard_opt_in, UserPreferences.mascot_enabled)
    result = dict(db.execute(statement).mappings().one())
    db.commit()
    return result


@router.get("/workspaces/{workspace_id}/achievements")
def achievements(workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    counts = dict(db.execute(select(ActivityCounter.metric, ActivityCounter.value).where(ActivityCounter.workspace_id == workspace.id, ActivityCounter.user_id == user.id)).all())
    earned = dict(db.execute(select(EarnedAchievement.achievement_id, EarnedAchievement.earned_at).where(EarnedAchievement.workspace_id == workspace.id, EarnedAchievement.user_id == user.id)).all())
    return {"total": len(CATALOGUE), "earned": len(earned), "eligible": not user.is_guest, "preferences": preferences(db, user),
            "items": [{**definition, "progress": min(counts.get(definition["metric"], 0), definition["target"]),
                       "earned_at": earned[definition["id"]].isoformat() + "Z" if definition["id"] in earned else None} for definition in CATALOGUE]}


@router.get("/workspaces/{workspace_id}/leaderboard")
def leaderboard(workspace: Workspace = Depends(ready_workspace), user: User = Depends(current_user), db: Session = Depends(get_db)):
    entries = db.execute(select(User.id, User.full_name, ActivityCounter.value).join(ActivityCounter, ActivityCounter.user_id == User.id)
                         .join(Membership, (Membership.user_id == User.id) & (Membership.workspace_id == workspace.id))
                         .join(UserPreferences, UserPreferences.user_id == User.id)
                         .where(ActivityCounter.workspace_id == workspace.id, ActivityCounter.metric == "exported_versions", ActivityCounter.value > 0,
                                UserPreferences.leaderboard_opt_in.is_(True), User.is_active.is_(True), User.is_guest.is_(False))
                         .order_by(ActivityCounter.value.desc(), User.id).limit(20))
    return {"scope": "workspace", "opted_in": preferences(db, user)["leaderboard_opt_in"], "items": [
        {"rank": index, "user_id": row.id, "name": row.full_name, "exported_versions": row.value} for index, row in enumerate(entries, 1)]}
