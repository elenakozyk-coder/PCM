# AI Product Generation

## Active workspace flow

AI generation uses the existing FastAPI session and workspace RBAC. The legacy bearer-only `/api/ai/generate-product` route is disabled unless `ENABLE_LEGACY_API=true` in local mode; do not put its `AI_GENERATION_TOKEN` in browser code.

1. Authenticate through the PCM login flow and select a workspace the user may edit.
2. Upload one image as multipart field `file`:

   ```text
   POST /api/v1/workspaces/{workspace_id}/ai/products/generate-from-image
   Content-Type: multipart/form-data
   field: file
   ```

3. On success, the response is exactly the generated object: `title`, `description`, `category_suggestion`, and `attributes.color/material/style`. It is not saved or published automatically.
4. Supply a real SKU and optionally a previously uploaded workspace asset URL to the mapper:

   ```json
   {
     "sku": "PCM-1001",
     "product": {
       "title": "Біла футболка",
       "description": "Опис у першому абзаці.\n\nОпис у другому абзаці.",
       "category_suggestion": "Футболки",
       "attributes": {"color": "Білий", "material": "Ймовірно: бавовна", "style": "Кежуал"}
     },
     "image_urls": []
   }
   ```

   ```text
   POST /api/v1/workspaces/{workspace_id}/ai/products/map-draft
   ```

   The mapper returns the existing `CardInput` contract. Create the draft with `POST /api/v1/workspaces/{workspace_id}/products` using that payload. The caller provides the SKU; AI does not invent it. Review/approval remains a separate user action.

## Configuration and safeguards

Set server-only `OPENAI_API_KEY` and `OPENAI_VISION_MODEL` (default `gpt-4o`) in `.env` or the deployment secret manager. Never send the key to the browser. The workspace route checks configuration and authorizes `write_workspace` before calling the provider.

JPEG, PNG and static WEBP are decoded and normalized to JPEG with EXIF metadata removed. The upload is bounded to 8 MiB and 20 megapixels; provider concurrency is capped at four requests per process, each with a 60-second route timeout and a workspace/user rate limit. Configure the reverse proxy request-body limit and timeout as well; multipart parsing happens before the route's bounded image read.

The system prompt follows the supplied Ukrainian product brief. The provider uses strict JSON Schema; server validation still checks the exact fields, a title up to 60 characters, and a 2–3 paragraph description. Markdown fences are accepted only as a complete outer wrapper. Duplicate JSON keys, extra properties and malformed output are rejected. Unrecognized photos return `PRODUCT_NOT_RECOGNIZED`; only successful generation settles the AI ticket, while failures refund its reservation. Errors use the PCM envelope with HTTP `code` and machine-readable `error_code`.

## Verification

```powershell
py -3.13 -m pytest tests/test_generation.py tests/test_ai_product_generation.py -q
```

The tests cover the authenticated workspace route, image validation, provider payload/schema, unrecognized-product refunds and mapping into the draft-creation contract. Provider calls are mocked; a live smoke test requires a valid server API key and may incur provider charges.
