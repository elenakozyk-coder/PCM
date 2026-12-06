# Project Folder Triage

## 1. Keep
- `app/` - core FastAPI backend (imports OK, startup tests pass)
- `tests/` - test suite (backend tests pass)
- `migrations/` - Alembic migrations
- `deploy/` - deployment configs (nginx, compose)
- `frontend/` - React/Vite UI
- `docs/` - documentation
- `scripts/` - helper scripts
- `.github/` - CI workflows
- `.vscode/` - editor settings
- root config files (`compose.yaml`, `Dockerfile`, `requirements.txt`, etc.)

## 2. Needs fix
- `app/schemas/` - Pydantic v2 deprecation warnings (class-based `config`, `schema_json` field shadowing `BaseModel`). Recommend migrate to `ConfigDict` and rename field.

## 3. Delete
- `My kitchen` - accidental empty file, no references. Removed.