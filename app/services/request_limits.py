from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse


class RequestSizeLimit:
    """Count actual bytes, including chunked uploads without Content-Length."""
    def __init__(self, app, max_bytes=128 * 1024 * 1024):
        self.app, self.max_bytes = app, max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers", []))
        limit = 12 * 1024 * 1024 if scope.get("method") == "POST" and scope.get("path", "").startswith("/api/v1/workspaces/") and scope.get("path", "").endswith("/supplier-imports") else self.max_bytes
        if scope.get("path", "").startswith("/api/v1/billing/monobank/"):
            limit = 1024 * 1024
        if scope.get("path") == "/api/ai/openrouter":
            limit = 5 * 1024 * 1024
        length = headers.get(b"content-length")
        if length:
            try:
                if int(length) > limit or int(length) < 0:
                    raise ValueError()
            except ValueError:
                response = JSONResponse({"status":"error", "code":413, "message":"Запит перевищує допустимий розмір"}, status_code=413)
                return await response(scope, receive, send)
        consumed = 0
        async def bounded_receive():
            nonlocal consumed
            message = await receive()
            if message["type"] == "http.request":
                consumed += len(message.get("body", b""))
                if consumed > limit:
                    raise HTTPException(413, detail="Запит перевищує допустимий розмір")
            return message
        await self.app(scope, bounded_receive, send)
