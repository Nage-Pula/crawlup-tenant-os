# CC Prompt: Brick OCR1, self-hosted OCR microservice and integration (PYTHON SERVICE + NODE + OWNER-WEB)

Fresh CC session. This SUPERSEDES the E2 OCR driver prompt (docs/prompts/CC_Prompt_Brick_E2_OCR_Bill_Reading.md is marked superseded and is not run). Zero per-call cost, no AWS needed. Builds on P1 (payment submissions, storage, multer), E1 (utility bills), T1 (tenants). It runs fully on the dev Mac and is deployed next to Node later.

Standing rules: read each file before editing, no em or en dashes anywhere, no git commands, Node 22, money as integer paise, owner_account_id isolation (404 across accounts), public UUIDs only, mass-assignment guard, audit in the same transaction, every new Node route in backend/tests/route_registry.js and the role matrix, dev DB backup before any migration, all existing tests stay green. Desktop parity for any UI, 320px held, guard QUICK plus --flows.

Privacy rules that bind this brick:
A. A full Aadhaar, PAN or licence number is never stored, logged or returned. The microservice masks to the last 4 before it returns, and the Node side stores only the last 4 and the name. The same masking runs over any extracted document text before it is saved.
B. OCR only prefills. The user confirms every field. Low confidence is shown, never hidden. No auto-save from a scan, no auto-approve of a payment.
C. Never block the user. If the OCR service is down or unsure, return ocr_available false and let the user type the value by hand.

## Parts
1. Python OCR microservice (ocr-service/): FastAPI plus Uvicorn, CPU only, PaddleOCR primary with pytesseract or EasyOCR fallback, OpenCV and Pillow pre-processing, PyMuPDF for PDFs. Binds to 127.0.0.1:8001, X-Internal-API-Key on every route except /health, never writes files, never logs raw text. Endpoints: GET /health, POST /extract/payment, /extract/id-card, /extract/bill, /extract/document. 5 MB image or 10 MB PDF, magic byte check, confidence per field.
2. Node integration: an ocr client (OCR_SERVICE_URL, OCR_INTERNAL_KEY, fast timeout, ocr_available false on any failure), a guarded migration (tenancy.agreement_text, tenant id_doc_key, id_doc_kept_at, ocr_used), authenticated owner and staff routes scan-payment, scan-id, scan-bill, scan-document. Integrations moves from Needs setup to On when /health answers.
3. owner-web: payment screenshot dropzone with a green, amber or red badge on Record payment and Verify; Scan ID with consent on Add tenant; bill reading on the Bills Upload; a tenancy Documents area. Desktop and mobile parity.
4. Tests: Python (mocked OCR text for GPay, PhonePe, Paytm, BHIM, ID cards, bills, the internal key), Node (mocked client, duplicate UTR and amount match, offline fallback, isolation, no full ID number anywhere, registry, migration twice), owner-web guard states and a flow with a stubbed Node answer.
5. Deploy note in docs/DEPLOY_AWS.md (no deploy), and a README in ocr-service. Node and its tests pass with the OCR service NOT running.

Stop after OCR1. Do not start IM1 or the platform admin.
