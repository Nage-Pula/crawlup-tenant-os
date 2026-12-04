import io
import os

os.environ["OCR_INTERNAL_KEY"] = "test-key"

from fastapi.testclient import TestClient
from PIL import Image

from app import engine, main

client = TestClient(main.app)
H = {"X-Internal-API-Key": "test-key"}


def png():
    b = io.BytesIO()
    Image.new("RGB", (200, 100), "white").save(b, "PNG")
    return b.getvalue()


def test_health_open():
    r = client.get("/health")
    assert r.status_code == 200 and "engine_ready" in r.json() and "model_load_state" in r.json()


def test_key_required_on_every_route():
    for route in ["payment", "id-card", "bill", "document", "meter"]:
        assert client.post(f"/extract/{route}", files={"file": ("a.png", png(), "image/png")}).status_code == 401
        assert client.post(f"/extract/{route}", headers={"X-Internal-API-Key": "wrong"}, files={"file": ("a.png", png(), "image/png")}).status_code == 401


def test_magic_bytes_not_content_type():
    r = client.post("/extract/payment", headers=H, files={"file": ("a.png", b"this is not a picture at all", "image/png")})
    assert r.status_code == 415
    r = client.post("/extract/payment", headers=H, files={"file": ("a.pdf", b"%PDF-1.4 hello world", "application/pdf")})
    assert r.status_code == 415, "payment screenshots may not be PDFs"


def test_size_limits():
    big = b"\x89PNG\r\n\x1a\n" + b"0" * (5 * 1024 * 1024 + 10)
    assert client.post("/extract/id-card", headers=H, files={"file": ("a.png", big, "image/png")}).status_code == 413


def test_full_pipeline_with_stubbed_engine(monkeypatch):
    monkeypatch.setattr(engine, "available", lambda: True)
    monkeypatch.setattr(engine, "read_lines", lambda g: [("Paid to X", 0.9), ("Rs. 500", 0.9), ("UPI Ref No: 123456789012", 0.9), ("Payment successful", 0.9)])
    r = client.post("/extract/payment", headers=H, files={"file": ("a.png", png(), "image/png")})
    assert r.status_code == 200
    j = r.json()
    assert j["utr_number"] == "123456789012" and j["extracted_amount_paise"] == 50000 and j["status_detected"] == "success"


def test_no_engine_is_503(monkeypatch):
    monkeypatch.setattr(engine, "available", lambda: False)
    assert client.post("/extract/bill", headers=H, files={"file": ("a.png", png(), "image/png")}).status_code == 503


def test_meter_route_with_stubbed_engine(monkeypatch):
    monkeypatch.setattr(engine, "available", lambda: True)
    monkeypatch.setattr(engine, "read_lines", lambda g: [("kWh", 0.9), ("01234.5", 0.92)])
    r = client.post("/extract/meter", headers=H, files={"file": ("m.png", png(), "image/png")})
    assert r.status_code == 200 and r.json()["reading_kwh"] == 1234
