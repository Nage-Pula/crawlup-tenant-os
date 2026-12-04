"""Self hosted OCR microservice. Binds to 127.0.0.1:8001 (see README). Every route except /health needs X-Internal-API-Key.

Nothing is written to disk. Raw OCR text is never logged: only the route, the size, the engine and the latency."""
import hmac
import logging
import os
import time

from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile

from . import engine, extractors, filetype, preprocess
from .observability import init_sentry

log = logging.getLogger("ocr")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

init_sentry()

app = FastAPI(title="rental-saas OCR", docs_url=None, redoc_url=None, openapi_url=None)


def internal_key() -> str:
    return os.environ.get("OCR_INTERNAL_KEY", "")


def require_key(x_internal_api_key: str = Header(default="")):
    expected = internal_key()
    # No key configured means the service refuses everything: it never runs open.
    if not expected or not hmac.compare_digest(x_internal_api_key.encode(), expected.encode()):
        raise HTTPException(status_code=401, detail="unauthorized")


@app.get("/health")
def health():
    st = engine.status()
    return {"ok": True, "engine_ready": st["loaded"], "engine": st["engine"], "model_load_state": "loaded" if st["loaded"] else ("failed" if st["tried"] else "not_loaded")}


async def _read(file: UploadFile, allow_pdf: bool):
    buf = await file.read(filetype.MAX_PDF_BYTES + 1)
    kind = filetype.sniff(buf)
    if kind is None or (kind == "pdf" and not allow_pdf):
        raise HTTPException(status_code=415, detail="unsupported file type")
    limit = filetype.MAX_PDF_BYTES if kind == "pdf" else filetype.MAX_IMAGE_BYTES
    if len(buf) > limit:
        raise HTTPException(status_code=413, detail="file too large")
    return buf, kind


def _ocr(buf: bytes, kind: str, route: str):
    t0 = time.monotonic()
    if not engine.available():
        raise HTTPException(status_code=503, detail="no OCR engine available")
    try:
        pages = preprocess.images_from_bytes(buf, kind)
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=422, detail="the file could not be read as a picture")
    lines, confs = [], []
    for page in pages:
        for text, conf in engine.read_lines(page):
            if text.strip():
                lines.append(text.strip())
                confs.append(conf)
    oc = extractors.mean_conf(confs) if confs else 0.0
    log.info("route=%s kind=%s bytes=%d pages=%d lines=%d engine=%s ms=%d", route, kind, len(buf), len(pages), len(lines), engine.status()["engine"], (time.monotonic() - t0) * 1000)
    return lines, oc


@app.post("/extract/payment", dependencies=[Depends(require_key)])
async def extract_payment(file: UploadFile = File(...)):
    buf, kind = await _read(file, allow_pdf=False)
    lines, oc = _ocr(buf, kind, "payment")
    return extractors.extract_payment(lines, oc)


@app.post("/extract/id-card", dependencies=[Depends(require_key)])
async def extract_id_card(file: UploadFile = File(...)):
    buf, kind = await _read(file, allow_pdf=False)
    lines, oc = _ocr(buf, kind, "id-card")
    return extractors.extract_id_card(lines, oc)


@app.post("/extract/bill", dependencies=[Depends(require_key)])
async def extract_bill(file: UploadFile = File(...)):
    buf, kind = await _read(file, allow_pdf=True)
    lines, oc = _ocr(buf, kind, "bill")
    return extractors.extract_bill(lines, oc)


@app.post("/extract/document", dependencies=[Depends(require_key)])
async def extract_document(file: UploadFile = File(...)):
    buf, kind = await _read(file, allow_pdf=True)
    lines, oc = _ocr(buf, kind, "document")
    return extractors.extract_document(lines, oc)


@app.post("/extract/meter", dependencies=[Depends(require_key)])
async def extract_meter(file: UploadFile = File(...)):
    buf, kind = await _read(file, allow_pdf=False)
    lines, oc = _ocr(buf, kind, "meter")
    return extractors.extract_meter(lines, oc)
