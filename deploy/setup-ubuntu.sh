#!/usr/bin/env bash
# Bootstrap a fresh Ubuntu 24.04 server (AWS ap-south-2 Hyderabad) for CrawlUP. Run once as a sudo user: bash deploy/setup-ubuntu.sh
# Installs Node 22, PM2, Nginx, Certbot, Python (OCR) and a firewall. Does not touch secrets: create backend/.env and ocr-service/.env yourself.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/crawlup}"
WEB_DIR=/var/www/crawlup/owner-web

sudo apt-get update
sudo apt-get install -y curl git nginx certbot python3-certbot-nginx ufw build-essential \
  python3 python3-venv python3-pip tesseract-ocr libgl1 libglib2.0-0

# Node 22 (matches .nvmrc) and PM2
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo npm install -g pm2
pm2 startup systemd -u "$USER" --hp "$HOME" | tail -1 | sudo bash || true

# Folders
sudo mkdir -p "$APP_DIR" "$WEB_DIR"
sudo chown -R "$USER":"$USER" "$APP_DIR" "$WEB_DIR"

# Nginx site (edit nothing here: certificates come from certbot)
if [ -f "$APP_DIR/deploy/nginx-crawlup.conf" ]; then
  sudo cp "$APP_DIR/deploy/nginx-crawlup.conf" /etc/nginx/sites-available/crawlup
  sudo ln -sf /etc/nginx/sites-available/crawlup /etc/nginx/sites-enabled/crawlup
  sudo rm -f /etc/nginx/sites-enabled/default
fi

# Firewall: SSH and web only. The API (4000) and OCR (8001) listen on 127.0.0.1.
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw --force enable

cat <<MSG

Next steps:
 1. Clone the repo into $APP_DIR, then: (cd backend && npm ci --omit=dev) and (cd owner-web && npm ci && npm run build && cp -r dist/* $WEB_DIR/)
 2. OCR: cd ocr-service && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
 3. Create backend/.env (NODE_ENV=production, DB_*, DB_SSL=true, JWT_SECRET, CORS_ORIGINS=https://tenant.crawlup.in, SENTRY_DSN ...) and ocr-service/.env
 4. node backend/src/db/migrate.js
 5. sudo certbot --nginx -d tenant.crawlup.in -d api.crawlup.in && sudo nginx -t && sudo systemctl reload nginx
 6. cd $APP_DIR && pm2 start ecosystem.config.cjs && pm2 save
MSG
