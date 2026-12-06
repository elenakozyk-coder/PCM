import asyncio
from io import BytesIO
import json
import os
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from pydantic import SecretStr

# Isolate settings from host DEBUG values such as "release" and real credentials.
os.environ["DEBUG"] = "false"
os.environ["OPENAI_API_KEY"] = ""
os.environ["AI_GENERATION_TOKEN"] = ""

from app.api.ai_products import router
from app.config import settings
from app.services.ai.product_generation import (
    GenerationError, generate_product, normalize_image, parse_product_json, response_schema,
)
from app.services.integrations.ai_product_mapping import to_pim_draft


PRODUCT = {
    "title": "Біла футболка у повсякденному стилі",
    "description": "Біла футболка доповнить повсякденний образ.\n\nПоєднуйте її з улюбленими речами.",
    "category_suggestion": "Футболки",
    "attributes": {"color": "Білий", "material": "Не визначено", "style": "Кежуал"},
}


def photo():
    output = BytesIO()
    Image.new("RGB", (32, 32), "white").save(output, "PNG")
    return output.getvalue()


class ProductGenerationTests(unittest.TestCase):
    def test_fences_and_mapping(self):
        product = parse_product_json("```json\n" + json.dumps(PRODUCT) + "\n```")
        draft = to_pim_draft(product, sku=" TEST-1 ")
        self.assertEqual(draft["sku"], "TEST-1")
        self.assertEqual(draft["title"], PRODUCT["title"])
        self.assertEqual(draft["attributes"], product.attributes.model_dump())
        self.assertNotIn("status", draft)
        self.assertEqual(draft["notes"], "AI-чернетка. Перевірте характеристики перед експортом.")
        self.assertEqual(draft["price"], None)

    def test_invalid_outputs(self):
        invalid = ["not json", "[]", '{"title":"a","title":"b"}',
                   json.dumps({**PRODUCT, "title": "x" * 61}),
                   json.dumps({**PRODUCT, "description": "One paragraph"}),
                   json.dumps({**PRODUCT, "price": 123})]
        for value in invalid:
            with self.subTest(value=value), self.assertRaises(GenerationError):
                parse_product_json(value)

    def test_unrecognized(self):
        with self.assertRaises(GenerationError) as caught:
            parse_product_json('{"error":"PRODUCT_NOT_RECOGNIZED"}')
        self.assertEqual(caught.exception.status, 422)

    def test_image_validation(self):
        image = normalize_image(photo())
        self.assertEqual(Image.open(BytesIO(image)).format, "JPEG")
        with self.assertRaises(GenerationError):
            normalize_image(b"fake image")

    def test_schema_references(self):
        schema = response_schema()
        self.assertIn("GeneratedAttributes", schema["$defs"])
        self.assertFalse(schema["additionalProperties"])
        self.assertNotIn("maxLength", schema["properties"]["product"]["anyOf"][0]["properties"]["title"])

    def test_api_auth_success_and_errors(self):
        app = FastAPI()
        app.include_router(router)
        client = TestClient(app)
        with patch.object(settings, "ai_generation_token", SecretStr("test-token")):
            self.assertEqual(client.post("/api/ai/generate-product", files={"file": ("x.png", photo())}).status_code, 401)
            headers = {"Authorization": "Bearer test-token"}
            with patch("app.api.ai_products.generate_product", AsyncMock(return_value=parse_product_json(json.dumps(PRODUCT)))):
                response = client.post("/api/ai/generate-product", headers=headers, files={"file": ("x.png", photo())})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json(), PRODUCT)
                bad = client.post("/api/ai/generate-product", headers=headers, files={"file": ("x.png", b"fake")})
                self.assertEqual(bad.status_code, 422)
            with patch("app.api.ai_products.generate_product", AsyncMock(side_effect=GenerationError("AI_TIMEOUT", "timeout", 504))):
                response = client.post("/api/ai/generate-product", headers=headers, files={"file": ("x.png", photo())})
                self.assertEqual(response.status_code, 504)
                self.assertEqual(response.json()["detail"]["code"], "AI_TIMEOUT")

    def test_provider_payload_and_unrecognized(self):
        async def check():
            mock = AsyncMock()
            response = unittest.mock.Mock()
            response.status_code, response.is_error = 200, False
            response.json.return_value = {"choices": [{"finish_reason": "stop", "message": {"content": json.dumps({"product": PRODUCT})}}]}
            mock.post.return_value = response
            with patch.object(settings, "openai_api_key", SecretStr("dummy")), patch("app.services.ai.product_generation.httpx.AsyncClient") as factory:
                factory.return_value.__aenter__.return_value = mock
                result = await generate_product(normalize_image(photo()))
                self.assertEqual(result.title, PRODUCT["title"])
                payload = mock.post.call_args.kwargs["json"]
                self.assertTrue(payload["response_format"]["json_schema"]["strict"])
                self.assertTrue(payload["messages"][1]["content"][1]["image_url"]["url"].startswith("data:image/jpeg;base64,"))
                response.json.return_value["choices"][0]["message"]["content"] = '{"product": null}'
                with self.assertRaises(GenerationError) as caught:
                    await generate_product(normalize_image(photo()))
                self.assertEqual(caught.exception.code, "PRODUCT_NOT_RECOGNIZED")
        asyncio.run(check())

    def test_empty_api_key_fails_before_network_client_creation(self):
        with patch.object(settings, "openai_api_key", SecretStr("")), patch(
            "app.services.ai.product_generation.httpx.AsyncClient"
        ) as client_factory:
            with self.assertRaises(GenerationError) as caught:
                asyncio.run(generate_product(normalize_image(photo())))

        self.assertEqual(caught.exception.code, "AI_NOT_CONFIGURED")
        client_factory.assert_not_called()


if __name__ == "__main__":
    unittest.main()
