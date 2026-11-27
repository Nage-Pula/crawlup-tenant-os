'use strict';

// The development machine ignores upper and lower case in file names and (lower_case_table_names=2) in table names. The server
// does not: Ubuntu file names and RDS MySQL on Linux (lower_case_table_names=0) are case sensitive. A name that works on the Mac
// and has the wrong case would only fail on the first deploy. This test finds those without needing Linux.

require('./helpers/env');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BACKEND = path.join(__dirname, '..');
const MIGRATIONS = path.join(BACKEND, '..', 'database', 'migrations');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function tableNames() {
  const names = new Set();
  for (const f of fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql'))) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
    for (const m of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([A-Za-z0-9_]+)`?/gi)) names.add(m[1]);
  }
  return names;
}

test('every table name used in SQL has exactly the case it was created with', () => {
  const tables = tableNames();
  assert.ok(tables.size >= 20, 'the migrations define the tables');
  const lower = new Map([...tables].map((t) => [t.toLowerCase(), t]));
  const files = [...walk(path.join(BACKEND, 'src')), ...walk(path.join(BACKEND, 'tests')), ...walk(path.join(BACKEND, 'dev'))];
  const wrong = [];
  const pattern = /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|REFERENCES|TRUNCATE)\s+`?([A-Za-z_][A-Za-z0-9_]*)`?/g;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(pattern)) {
      const name = m[1];
      const real = lower.get(name.toLowerCase());
      if (real && real !== name) wrong.push(`${path.relative(BACKEND, file)}: "${name}" should be "${real}"`);
    }
  }
  // The migrations themselves too: a foreign key to a table spelled in another case breaks on Linux.
  for (const f of fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql'))) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
    for (const m of sql.matchAll(/\b(?:REFERENCES|ALTER\s+TABLE|FROM|JOIN|INTO|UPDATE)\s+`?([A-Za-z_][A-Za-z0-9_]*)`?/gi)) {
      const real = lower.get(m[1].toLowerCase());
      if (real && real !== m[1]) wrong.push(`migrations/${f}: "${m[1]}" should be "${real}"`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('every relative require uses the exact case of the file or folder on disk', () => {
  const files = [...walk(path.join(BACKEND, 'src')), ...walk(path.join(BACKEND, 'tests')), ...walk(path.join(BACKEND, 'dev')), path.join(BACKEND, 'app.js')];
  const wrong = [];

  function exactCase(target) {
    // Walk from the backend folder down, comparing each segment with the real directory listing.
    const rel = path.relative(BACKEND, target);
    let dir = BACKEND;
    for (const seg of rel.split(path.sep)) {
      if (seg === '..') { dir = path.dirname(dir); continue; }
      if (!fs.existsSync(dir)) return false;
      if (!fs.readdirSync(dir).includes(seg)) return false;
      dir = path.join(dir, seg);
    }
    return true;
  }

  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      const base = path.resolve(path.dirname(file), m[1]);
      const candidates = [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')];
      const hit = candidates.find((c) => fs.existsSync(c));
      if (!hit) continue; // a require of a file that is not there fails loudly on its own
      if (!exactCase(hit)) wrong.push(`${path.relative(BACKEND, file)}: require('${m[1]}')`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('the database name used by the app has no capital letters (database names are case sensitive on Linux)', () => {
  const example = fs.readFileSync(path.join(BACKEND, '.env.example'), 'utf8');
  const name = (example.match(/^DB_NAME=(.+)$/m) || [])[1];
  assert.match(name, /^[a-z0-9_]+$/);
});
