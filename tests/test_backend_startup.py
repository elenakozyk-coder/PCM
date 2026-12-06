from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.config import Settings
from app.main import app
from app.models.product import Product


class BackendStartupTests(unittest.TestCase):
    def test_release_debug_value_does_not_crash(self):
        self.assertFalse(Settings(debug="release", _env_file=None).debug)
        self.assertFalse(Settings(debug="production", _env_file=None).debug)
        self.assertTrue(Settings(debug="true", _env_file=None).debug)

    def test_readiness_reports_database_outage_without_exposing_connection_details(self):
        # This endpoint check deliberately does not start the real lifespan/workers.
        client = TestClient(app)
        try:
            with patch("app.main.engine.connect", side_effect=RuntimeError("database-password-must-stay-private")):
                response = client.get("/api/ready")
                self.assertEqual(response.status_code, 503)
                self.assertEqual(response.json(), {"status": "error", "code": 503, "message": "Database is unavailable"})
                self.assertNotIn("database-password-must-stay-private", response.text)
        finally:
            client.close()

    def test_startup_health_pages_and_cors(self):
        with TemporaryDirectory() as directory:
            database = Path(directory) / "startup.db"
            engine = create_engine("sqlite:///" + database.as_posix(), connect_args={"check_same_thread": False})
            with patch("app.main.engine", engine), patch("app.main.settings.run_workers", False):
                with TestClient(app) as client:
                    self.assertEqual(client.get("/api/health").json(), {"status": "ok"})
                    self.assertEqual(client.get("/").status_code, 200)
                    self.assertEqual(client.get("/static/app.js").status_code, 200)
                    self.assertEqual(client.get("/docs").status_code, 200)
                    specification = client.get("/openapi.json")
                    self.assertEqual(specification.status_code, 200)
                    parameters = specification.json()["paths"]["/api/v1/workspaces/{workspace_id}/logs/page"]["get"]["parameters"]
                    self.assertTrue({"q", "status", "destination", "date_from", "date_to", "offset", "limit"}.issubset({item["name"] for item in parameters}))
                    response = client.options("/api/ai/generate-product", headers={
                        "Origin": "http://localhost:5173",
                        "Access-Control-Request-Method": "POST",
                        "Access-Control-Request-Headers": "authorization,content-type",
                    })
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.headers["access-control-allow-origin"], "http://localhost:5173")
                    denied = client.options("/api/health", headers={
                        "Origin": "https://untrusted.example",
                        "Access-Control-Request-Method": "GET",
                    })
                    self.assertNotIn("access-control-allow-origin", denied.headers)
                    with engine.begin() as connection:
                        connection.execute(Product.__table__.insert().values(sku="TEST-KEEP", name="Demo to keep", status="IMPORTED"))
                # A second startup must preserve catalog records, including test SKUs.
                with TestClient(app):
                    with engine.connect() as connection:
                        self.assertEqual(connection.execute(text("SELECT count(*) FROM products WHERE sku='TEST-KEEP'")).scalar(), 1)
            engine.dispose()


if __name__ == "__main__":
    unittest.main()
