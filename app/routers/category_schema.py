from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.category_schema import CategorySchema
from app.models.saas import Workspace
from app.schemas.category_schema import (
    CategorySchemaCreate,
    CategorySchemaRead,
    CategorySchemaSuggestResponse,
    CategorySchemaUpdate,
    CategorySchemaValidateRequest,
    CategorySchemaValidateResponse,
)
from app.services.category_validation import CategoryValidator
from app.services.rbac import write_workspace
from app.services.security import ready_workspace

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["PCM category schemas"])


@router.get("/category-schemas", response_model=list[CategorySchemaRead])
def list_category_schemas(
    workspace: Workspace = Depends(ready_workspace),
    db: Session = Depends(get_db),
    active_only: bool = Query(True),
):
    query = select(CategorySchema).where(CategorySchema.workspace_id == workspace.id)
    if active_only:
        query = query.where(CategorySchema.is_active.is_(True))
    query = query.order_by(CategorySchema.category, CategorySchema.version.desc())
    return db.scalars(query).all()


@router.post("/category-schemas", response_model=CategorySchemaRead, status_code=201)
def create_category_schema(
    payload: CategorySchemaCreate,
    workspace: Workspace = Depends(write_workspace),
    db: Session = Depends(get_db),
):
    existing = db.scalar(
        select(CategorySchema).where(
            CategorySchema.workspace_id == workspace.id,
            CategorySchema.category == payload.category,
            CategorySchema.is_active.is_(True),
        )
    )
    if existing:
        raise HTTPException(
            status_code=409,
            detail=f"Active schema for category '{payload.category}' already exists. Deactivate it first or update.",
        )

    schema = CategorySchema(
        workspace_id=workspace.id,
        category=payload.category,
        schema_json=payload.schema_json,
        marketplace_map=payload.marketplace_map,
    )
    db.add(schema)
    db.commit()
    db.refresh(schema)
    return schema


@router.get("/category-schemas/{schema_id}", response_model=CategorySchemaRead)
def get_category_schema(
    schema_id: str,
    workspace: Workspace = Depends(ready_workspace),
    db: Session = Depends(get_db),
):
    schema = db.scalar(
        select(CategorySchema).where(
            CategorySchema.id == schema_id,
            CategorySchema.workspace_id == workspace.id,
        )
    )
    if not schema:
        raise HTTPException(status_code=404, detail="Category schema not found")
    return schema


@router.put("/category-schemas/{schema_id}", response_model=CategorySchemaRead)
def update_category_schema(
    schema_id: str,
    payload: CategorySchemaUpdate,
    workspace: Workspace = Depends(write_workspace),
    db: Session = Depends(get_db),
):
    schema = db.scalar(
        select(CategorySchema).where(
            CategorySchema.id == schema_id,
            CategorySchema.workspace_id == workspace.id,
        )
    )
    if not schema:
        raise HTTPException(status_code=404, detail="Category schema not found")

    if payload.schema_json is not None:
        schema.schema_json = payload.schema_json
    if payload.marketplace_map is not None:
        schema.marketplace_map = payload.marketplace_map
    if payload.is_active is not None:
        schema.is_active = payload.is_active

    db.commit()
    db.refresh(schema)
    return schema


@router.delete("/category-schemas/{schema_id}", status_code=204)
def deactivate_category_schema(
    schema_id: str,
    workspace: Workspace = Depends(write_workspace),
    db: Session = Depends(get_db),
):
    schema = db.scalar(
        select(CategorySchema).where(
            CategorySchema.id == schema_id,
            CategorySchema.workspace_id == workspace.id,
        )
    )
    if not schema:
        raise HTTPException(status_code=404, detail="Category schema not found")

    schema.is_active = False
    db.commit()


@router.post("/category-schemas/validate", response_model=CategorySchemaValidateResponse)
def validate_against_schema(
    payload: CategorySchemaValidateRequest,
    workspace: Workspace = Depends(ready_workspace),
    db: Session = Depends(get_db),
):
    validator = CategoryValidator(db, workspace.id)
    result = validator.validate(payload.category, payload.payload, payload.marketplace)
    return result


@router.get("/category-schemas/suggest", response_model=CategorySchemaSuggestResponse)
def suggest_categories(
    workspace: Workspace = Depends(ready_workspace),
    db: Session = Depends(get_db),
):
    validator = CategoryValidator(db, workspace.id)
    categories = validator.get_suggested_categories()
    return {"categories": categories}