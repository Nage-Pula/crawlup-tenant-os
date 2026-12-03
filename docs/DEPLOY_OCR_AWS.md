# Bringing OCR online on AWS Lightsail (venv, PM2, RAM safe)

Server: Ubuntu, 2 GB RAM plus 2 GB swap. `crawlup-api` already runs under PM2 on 127.0.0.1:4000. OCR is the self hosted PaddleOCR FastAPI service in `ocr-service/`. It is memory heavy, so it runs as its own PM2 app, capped at 900 MB, on loopback only. Run every step over SSH as `ubuntu`, in `~/crawlup`.

## What was checked in the repo

- Entry `ocr-service/app/main.py`, app `app.main:app`. Routes: `GET /health`, `POST /extract/payment`, `/extract/id-card`, `/extract/bill`, `/extract/document`.
- Auth: every `/extract/*` route needs the header `X-Internal-API-Key`. With no `OCR_INTERNAL_KEY` set the service answers 401 to everything. `/health` is the one open route (it returns only engine status, and the Node health check calls it without a key).
- Bind and port are not environment settings. They are the uvicorn arguments in `ecosystem.config.cjs`: `127.0.0.1`, `8001`, 1 worker.
- The service reads `ocr-service/.env` itself (python-dotenv). The only keys are `OCR_INTERNAL_KEY` and `OCR_SENTRY_DSN`.
- Python: the Dockerfile uses 3.11. Ubuntu 22.04 ships 3.10 and 24.04 ships 3.12; check with `python3 --version`. 3.10 to 3.12 is expected to work with the pinned `paddlepaddle==2.6.2` (unverified on this box, step D shows it).
- The model loads lazily on the first scan, not at startup. So `/health` says `not_loaded` until the first scan, and Node reports `ocr_available: true` as soon as the service answers `/health`. Models download to `~/.paddleocr` once.
- Node side: `backend/src/modules/ocr/ocrClient.js` uses `OCR_SERVICE_URL` (default `http://127.0.0.1:8001`) and `OCR_INTERNAL_KEY`, timeout `OCR_TIMEOUT_MS` (25 s). With no key, or on any failure, it answers `ocr_available: false` and people type the values. Routes (owner and staff): `GET /ocr/status`, `POST /ocr/scan-payment`, `/ocr/scan-id`, `/ocr/scan-bill`, `/ocr/scan-document`.

## A. System packages

```bash
sudo apt update
sudo apt install -y python3-venv python3-pip libgl1 libglib2.0-0 libgomp1 libsm6 libxext6 libxrender1
# Optional fallback engine (used only if PaddleOCR cannot load). Small:
sudo apt install -y tesseract-ocr
df -h /          # PaddleOCR plus models need about 2 GB free
free -h          # confirm 2 GB RAM and 2 GB swap
```

`libgl1` and `libglib2.0-0` are for OpenCV, `libgomp1` is the OpenMP runtime Paddle needs, `libsm6 libxext6 libxrender1` are pulled in by the non-headless OpenCV that PaddleOCR installs.

## B. Virtual environment and Python packages

```bash
cd ~/crawlup/ocr-service
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install --no-cache-dir -r requirements.txt
deactivate
```

This is large and slow once (several minutes, a few hundred MB for the wheels). The PaddleOCR models (a few hundred MB) download in step D, not here. If pip is killed for memory, confirm swap with `free -h` and run it again.

## C. ocr-service/.env

```bash
cd ~/crawlup/ocr-service
KEY=$(openssl rand -hex 32)
cat > .env <<EOF
OCR_INTERNAL_KEY=$KEY
OCR_SENTRY_DSN=
EOF
chmod 600 .env
echo "$KEY"      # copy this once for step F, then clear the screen
```

Keys (names only): `OCR_INTERNAL_KEY` (required), `OCR_SENTRY_DSN` (optional, blank keeps Sentry off; set a DSN later and `pm2 restart crawlup-ocr --update-env`). `OCR_SENTRY_TRACES_SAMPLE_RATE` (optional, 0 to 1, default 0.2) sets how many `/extract` requests are traced. The same DSN also receives Python logs and traces (sentry-sdk 2.73.0 with the FastAPI integration, in `requirements.txt`). The OCR service is a separate Python process and reads only its own `ocr-service/.env`, not Platform > Settings, so after any change to these keys run `pm2 restart crawlup-ocr --update-env`. The internal key, image bytes, query strings, extracted text and any 12 digit number (Aadhaar or UTR) are removed before anything is sent. Host and port are not in this file: they are fixed to 127.0.0.1 and 8001 in `ecosystem.config.cjs`. `.env` is git ignored. Nothing real is committed.

## D. Manual smoke run, before PM2

Model download and any missing library must surface here, not under PM2.

```bash
cd ~/crawlup/ocr-service && source .venv/bin/activate
# 1. Import PaddleOCR and download the models (slow once). Expect: {'engine': 'paddleocr', 'loaded': True, ...}
python -c "from app import engine; print(engine.warm_up())"
# 2. Start the service by hand
uvicorn app.main:app --host 127.0.0.1 --port 8001 --workers 1
```

If step 1 prints `'engine': 'pytesseract'` or `loaded: False`, read its `error` field, fix the missing library, and do not continue to PM2. Then, in a second SSH session:

```bash
curl -s http://127.0.0.1:8001/health                      # {"ok":true,...}
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://127.0.0.1:8001/extract/payment   # 401 without the key
ss -ltnp | grep 8001                                      # must show 127.0.0.1:8001, never 0.0.0.0 or [::]
free -h
```

Stop the manual run with Ctrl+C in the first session, then `deactivate`.

## E. Start under PM2

```bash
cd ~/crawlup && source ~/.nvm/nvm.sh
pm2 start ecosystem.config.cjs --only crawlup-ocr
pm2 save
pm2 list                                                  # crawlup-api and crawlup-ocr both online
curl -s http://127.0.0.1:8001/health
free -h && pm2 monit                                      # let memory settle for a minute (q to quit)
```

`ecosystem.config.cjs` adds `crawlup-ocr` only if `ocr-service/.venv/bin/uvicorn` exists, so this works only after step B. The app block: venv python as interpreter, script `.venv/bin/uvicorn`, `app.main:app --host 127.0.0.1 --port 8001 --workers 1`, 1 instance, autorestart, `max_memory_restart: '900M'`, `OMP_NUM_THREADS=2`.

## F. Wire the backend

```bash
cd ~/crawlup/backend
# add these two lines to .env (edit with nano; do not paste the key into shell history or chat)
#   OCR_SERVICE_URL=http://127.0.0.1:8001
#   OCR_INTERNAL_KEY=<the same value as in ocr-service/.env>
nano .env
cd ~/crawlup && source ~/.nvm/nvm.sh
pm2 restart crawlup-api --update-env
pm2 logs crawlup-api --lines 20 --nostream
```

Confirm with a staff or owner login on the app: open a payment, bill or ID scan. The answer carries `ocr_available: true` (the `GET /ocr/status` route returns exactly `{"ocr_available": true}`). The first scan after every OCR restart loads the model and takes longer (several seconds, under the 25 s limit). If it is `false`, check the key matches in both files and `curl -s http://127.0.0.1:8001/health`. It is cached for 15 seconds.

## G. RAM watch

During the first real scans keep a second SSH session open:

```bash
watch -n 2 free -h
pm2 monit
pm2 list
```

Healthy: the API stays near 150 MB or less, OCR idles at a few hundred MB and rises while a scan runs (it may approach 600 to 800 MB right after the model loads), `free -h` keeps hundreds of MB available, and swap use stays small and does not climb. Scans are handled one at a time (one worker, a blocking OCR call), so memory does not multiply with traffic.

If OCR flaps (`pm2 list` restart count rising, or `pm2 logs crawlup-ocr` shows restarts on memory), `max_memory_restart` protects the API: PM2 restarts only the OCR process and Node keeps serving, with scans answering `ocr_available: false` until it is back. Note PM2 checks about every 30 seconds, and the 2 GB swap is the backstop for a sharp spike inside that window. If it keeps flapping, lower the load (large phone photos are the usual cause), or raise the cap only if `free -h` shows real headroom. Do not run a second worker.

## H. Exposure and reboot

- **Nothing public.** OCR has no nginx block and no subdomain; `deploy/aws/nginx-crawlup.conf` proxies only to 127.0.0.1:4000, and nothing in `deploy/` mentions 8001 except the note in `setup-ubuntu.sh` that it listens on 127.0.0.1. In the Lightsail console, Networking, IPv4 Firewall, the only rules must be SSH 22, HTTP 80, HTTPS 443. Do not add 8001. From your Mac this must fail: `curl -m 5 http://65.2.198.58:8001/health`.
- **Reboot.** No new systemd unit. `pm2 save` (step E) stores both apps and the existing `pm2 startup` unit resurrects them. After `sudo reboot`, wait a minute, then `pm2 list` shows both online. If `crawlup-ocr` is missing, `ls ocr-service/.venv/bin/uvicorn`, then `pm2 start ecosystem.config.cjs --only crawlup-ocr && pm2 save`.
- **Updating the service later:** `cd ~/crawlup/ocr-service && source .venv/bin/activate && pip install --no-cache-dir -r requirements.txt && deactivate && pm2 restart crawlup-ocr`.
