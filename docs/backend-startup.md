# Start the backend on Windows

Double-click `start-local.cmd` in the repository, then open <http://127.0.0.1:8000/#products>. Keep its terminal open: closing it or restarting Windows stops the local server. It is not installed as a Windows service. Run the launcher again whenever the server is stopped.

The launcher uses `.venv-server`, creates it if absent, builds the frontend if its build is absent, backs up the local database, and applies migrations before starting Uvicorn. It checks that an existing port 8000 listener actually serves SKU PRIM; it does not stop unrelated processes. Startup output is saved in `.runtime/start-*.log`.

After updating dependencies or frontend source, rebuild with:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-local.ps1
```

For backend development, add `-Reload`. Stop an existing local server with Ctrl+C in its own terminal before rebuilding/restarting.

Run from PowerShell:

```powershell
Set-Location 'C:\Users\Ілля\OneDrive\Έγγραφα\GitHub\sku-prim'
py -3.13 -m venv .venv-server
& .\.venv-server\Scripts\python.exe -m pip install -r requirements.txt
& .\.venv-server\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Keep the server terminal open. The old `.venv` references a missing Python 3.14 installation, so use `.venv-server` explicitly; activation is not required.

In another terminal:

```powershell
Invoke-RestMethod 'http://127.0.0.1:8000/api/health'
```

Expected response: `{"status":"ok"}`. The UI is at `/`, and API docs are at `/docs`. For access from another device or container, bind Uvicorn to `0.0.0.0` and use the backend machine's reachable hostname/IP in the frontend URL. `127.0.0.1` always identifies the calling machine/container.

The inherited `DEBUG=release` startup crash is handled by normalizing release/production to false. `.env` discovery and static/template paths resolve from the repository rather than the working directory. The default database path is also repository-relative; an explicit `DATABASE_URL` retains its configured behavior. Startup initializes schema but does not delete demo/test products.

CORS allows `localhost` and `127.0.0.1` on ports 3000 and 5173. For another frontend origin set `CORS_ORIGINS` to a JSON array in `.env`, then restart. Do not include URL paths or trailing slashes. Example:

```dotenv
CORS_ORIGINS='["http://localhost:4173","http://127.0.0.1:4173"]'
```

CORS cannot fix a refused TCP connection: ensure a listening server first. Avoid running two servers on port 8000. Inspect the owner with `Get-NetTCPConnection -LocalPort 8000 -State Listen` before stopping a process.

Dependency installation and `pip check` were verified in a fresh Python 3.13 environment using the current `requirements.txt`; no additional runtime dependency was needed for this fix. CORS middleware is supplied by FastAPI/Starlette.
