# ocr-service

Self hosted OCR for the rental app: payment screenshots, ID cards, utility bills and agreements. FastAPI, CPU only, no per-call cost.
It binds to 127.0.0.1:8001 and needs the header `X-Internal-API-Key` on every route except `/health`. It writes nothing to disk and
never logs raw text. Aadhaar, PAN and licence numbers are masked to the last 4 before anything is returned.

The Node app works without this service: when it is down, scans answer `ocr_available: false` and people type the values by hand.

## Run in development

```sh
cd ocr-service
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt            # PaddleOCR + fallbacks (large, a few minutes)
# or, for the unit tests and the HTTP layer only:  pip install -r requirements-dev.txt
export OCR_INTERNAL_KEY=dev-ocr-key         # use the same value as OCR_INTERNAL_KEY in backend/.env
uvicorn app.main:app --host 127.0.0.1 --port 8001
curl http://127.0.0.1:8001/health
```

Engines are tried in order: PaddleOCR, pytesseract (needs the `tesseract` binary), EasyOCR (`pip install easyocr`, optional).
`/health` shows which one loaded. The first OCR request loads the model (several seconds).

## Tests

```sh
pytest -q
```

The tests feed mocked OCR text (GPay, PhonePe, Paytm, BHIM, Aadhaar, PAN, licence, bills), so no engine is needed.

## Routes

| Route | Input | Returns |
|---|---|---|
| GET /health | | engine_ready, engine, model_load_state |
| POST /extract/payment | image (5 MB) | utr_number, extracted_amount_paise, status_detected, confidence, raw_lines |
| POST /extract/id-card | image (5 MB) | id_type, full_name, id_last4, dob, confidence (never the full number) |
| POST /extract/bill | image or PDF (10 MB) | amount_paise, due_date, units, consumer_no, biller_guess, confidence, raw_lines |
| POST /extract/document | image or PDF (10 MB) | text, blocks (ID numbers masked), confidence |
