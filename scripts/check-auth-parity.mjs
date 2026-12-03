#!/usr/bin/env node
// Fails when the shared sign in files differ between owner-web and tenant-web.
// Run from the repo root: node scripts/check-auth-parity.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = [
  'src/components/AuthLayout.jsx',
  'src/components/AuthLayout.css',
  'src/styles/auth-shell.css',
  'src/components/FloatingWhatsApp.jsx',
  'src/lib/authSupport.js',
];

let bad = 0;
for (const f of FILES) {
  let a; let b;
  try { a = readFileSync(join(ROOT, 'owner-web', f), 'utf8'); b = readFileSync(join(ROOT, 'tenant-web', f), 'utf8'); } catch (e) { console.error(`MISSING ${f}: ${e.message}`); bad += 1; continue; }
  if (a === b) { console.log(`same   ${f}`); continue; }
  bad += 1;
  const la = a.split('\n'); const lb = b.split('\n');
  let i = 0; while (i < la.length && i < lb.length && la[i] === lb[i]) i += 1;
  console.error(`DIFFER ${f} (first difference at line ${i + 1})\n  owner-web : ${la[i] ?? '(end)'}\n  tenant-web: ${lb[i] ?? '(end)'}`);
}
if (bad) { console.error(`\nauth parity FAILED: ${bad} file(s) differ. Copy the tenant-web version over the owner-web one (or the reverse, on purpose).`); process.exit(1); }
console.log('\nauth parity OK');
