// PM2 for the single Lightsail instance (Ubuntu, 1 GB RAM). Start: pm2 start ecosystem.config.cjs && pm2 save
// Settings come from backend/.env on the server (never committed): the API reads it itself from its working directory.
// Run this file from the folder that holds it (for example /home/ubuntu/crawlup), so ./backend resolves.
//
// OCR is deferred: PaddleOCR does not fit in 1 GB next to the API. The app already degrades to typing the values by hand when
// OCR_SERVICE_URL is unset. The entry below is kept for the day OCR moves to a bigger machine; it is only added when ocr-service/.venv exists,
// so a missing folder can never crash PM2.
const fs = require('fs');
const path = require('path');

const apps = [
  {
    name: 'crawlup-api',
    cwd: path.join(__dirname, 'backend'),
    script: 'src/server.js',
    exec_mode: 'fork',
    instances: 1,
    env: { NODE_ENV: 'production', HOST: '127.0.0.1', PORT: 4000, TZ: 'UTC' },
    // Restart before the 1 GB box starts swapping. The API normally sits well under 200 MB.
    max_memory_restart: '350M',
    kill_timeout: 12000,
    exp_backoff_restart_delay: 200,
    time: true,
  },
];

if (fs.existsSync(path.join(__dirname, 'ocr-service', '.venv', 'bin', 'uvicorn'))) {
  apps.push({
    name: 'crawlup-ocr',
    cwd: path.join(__dirname, 'ocr-service'),
    script: '.venv/bin/uvicorn',
    args: 'app.main:app --host 127.0.0.1 --port 8001',
    interpreter: 'none',
    env: { PYTHONUNBUFFERED: '1' },
    max_memory_restart: '1500M',
    kill_timeout: 8000,
    time: true,
  });
}

module.exports = { apps };
