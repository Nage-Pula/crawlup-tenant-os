// PM2 for the single Lightsail instance (Ubuntu, 2 GB RAM plus 2 GB swap). Start: pm2 start ecosystem.config.cjs && pm2 save
// Settings come from backend/.env on the server (never committed): the API reads it itself from its working directory.
// Run this file from the folder that holds it (for example /home/ubuntu/crawlup), so ./backend resolves.
//
// OCR (PaddleOCR) runs next to the API on loopback only. It is memory heavy, so it is capped: PM2 restarts it at 900 MB and the API
// is never touched. The entry is only added when ocr-service/.venv exists, so a missing venv can never crash PM2. Its settings
// (OCR_INTERNAL_KEY, optional OCR_SENTRY_DSN) come from ocr-service/.env, which the service reads itself. See docs/DEPLOY_OCR_AWS.md.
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
    // The API normally sits well under 200 MB; restart it if it ever grows past this.
    max_memory_restart: '350M',
    kill_timeout: 12000,
    exp_backoff_restart_delay: 200,
    time: true,
  },
];

const ocrDir = path.join(__dirname, 'ocr-service');
const ocrVenvBin = path.join(ocrDir, '.venv', 'bin');

if (fs.existsSync(path.join(ocrVenvBin, 'uvicorn'))) {
  apps.push({
    name: 'crawlup-ocr',
    cwd: ocrDir,
    interpreter: path.join(ocrVenvBin, 'python'),
    script: path.join(ocrVenvBin, 'uvicorn'),
    // Loopback only, one worker. Never change the host to 0.0.0.0.
    args: 'app.main:app --host 127.0.0.1 --port 8001 --workers 1',
    exec_mode: 'fork',
    instances: 1,
    autorestart: true,
    env: {
      PYTHONUNBUFFERED: '1',
      // Keep the math libraries from spawning a thread per core and inflating memory on the 2 vCPU box.
      OMP_NUM_THREADS: '2',
      MKL_NUM_THREADS: '2',
    },
    // PM2 checks about every 30 seconds. Over this size the OCR process is restarted; the API is a separate process and is untouched.
    max_memory_restart: '900M',
    kill_timeout: 8000,
    exp_backoff_restart_delay: 500,
    max_restarts: 15,
    time: true,
  });
}

module.exports = { apps };
