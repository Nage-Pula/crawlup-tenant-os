'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { DB_NAME } = require('../config/env');

const KEEP_DAILY = 7;
const KEEP_WEEKLY = 8;
const WEB_SEGMENTS = new Set(['public_html', 'public', 'www', 'htdocs', 'html']);

function resolveBackupDir() {
  const dir = path.resolve(process.env.BACKUP_DIR || path.join(os.homedir(), 'rental-saas-backups'));
  const hit = dir.split(path.sep).find((seg) => WEB_SEGMENTS.has(seg.toLowerCase()));
  if (hit) {
    throw Object.assign(new Error('backup dir is inside a web served path'), { code: 'BACKUP_DIR_WEB_PATH' });
  }
  return dir;
}

function resolveScript() {
  const candidates = [
    path.join(__dirname, '..', '..', 'scripts', 'backup.sh'),
    path.join(__dirname, '..', '..', '..', 'scripts', 'backup.sh'),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw Object.assign(new Error('backup.sh not found'), { code: 'BACKUP_SCRIPT_MISSING' });
  return found;
}

function backupPattern(dbName) {
  const escaped = dbName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped}_(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(\\d{2})Z\\.sql$`);
}

function isoWeekKey(y, m, d) {
  const date = new Date(Date.UTC(y, m - 1, d));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((date - yearStart) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

// Keeps the newest KEEP_DAILY backups plus the newest backup of each of the KEEP_WEEKLY most recent ISO weeks.
// Files that do not match the backup naming pattern are never returned.
function selectFilesToDelete(fileNames, dbName) {
  const re = backupPattern(dbName);
  const backups = fileNames
    .map((name) => ({ name, m: re.exec(name) }))
    .filter((x) => x.m)
    .map((x) => ({ name: x.name, weekKey: isoWeekKey(Number(x.m[1]), Number(x.m[2]), Number(x.m[3])) }))
    .sort((a, b) => (a.name < b.name ? 1 : -1));

  const keep = new Set(backups.slice(0, KEEP_DAILY).map((b) => b.name));
  const seenWeeks = [];
  for (const b of backups) {
    if (!seenWeeks.includes(b.weekKey)) {
      if (seenWeeks.length >= KEEP_WEEKLY) continue;
      seenWeeks.push(b.weekKey);
      keep.add(b.name);
    }
  }
  return backups.filter((b) => !keep.has(b.name)).map((b) => b.name);
}

function runDump(scriptPath, backupDir, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [scriptPath], {
      env: { ...process.env, BACKUP_DIR: backupDir },
      stdio: ['ignore', 'pipe', 'inherit'],
      timeout: timeoutMs,
    });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(out);
      else reject(Object.assign(new Error('backup script failed'), { code: `BACKUP_EXIT_${code}` }));
    });
  });
}

async function run(ctx) {
  const backupDir = resolveBackupDir();
  const scriptPath = resolveScript();

  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(backupDir, 0o700);

  await runDump(scriptPath, backupDir, Math.max(1000, ctx.deadline - Date.now()));

  const toDelete = selectFilesToDelete(fs.readdirSync(backupDir), DB_NAME);
  for (const name of toDelete) fs.unlinkSync(path.join(backupDir, name));

  return { rows: toDelete.length, truncated: false };
}

module.exports = { run, selectFilesToDelete };
