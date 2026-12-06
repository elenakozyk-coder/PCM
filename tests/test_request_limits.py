from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.services.errors import install_error_handlers
from app.services.request_limits import RequestSizeLimit


def test_chunked_and_declared_upload_limits():
    app = FastAPI()
    install_error_handlers(app)
    app.add_middleware(RequestSizeLimit, max_bytes=40)
    @app.post("/")
    def read_body(payload: dict):
        return payload
    client = TestClient(app)
    assert client.post("/",json={"a":"b"}).status_code == 200
    assert client.post("/",json={"a":"x" * 100}).status_code == 413
    def chunks():
        yield b'{"a":"'
        yield b'x' * 100
        yield b'"}'
    response = client.post("/",content=chunks(),headers={"Content-Type":"application/json"})
    assert response.status_code == 413
    assert response.json()["status"] == "error"
