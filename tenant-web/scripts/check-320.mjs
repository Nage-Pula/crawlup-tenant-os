#!/usr/bin/env node
// Layout guard for tenant-web: 320px is the smallest supported screen, and a wide screen must be a real layout, not a stretched phone.
//
//   npm run check:320
//
// Needs, running: the Vite dev server (http://localhost:5174, started with DEV_API pointing at the API) and a backend in development whose database
// holds the stress owner (cd backend && npm run seed:stress; its password is the development one below). USE A BACKEND WITH NO WHATSAPP TOKEN
// (WHATSAPP_ACCESS_TOKEN= and WHATSAPP_PHONE_NUMBER_ID= set empty), so nothing is really sent. It signs the stress owner in with the password, makes a
// property, tenant, payment, claim, bill and request through the API, marks the renter as registered (Google and WhatsApp are not available in a test
// run, so it does that one step in the database: set CHECK_DB_NAME, default rental_saas_test), signs the renter in with the password, then walks
// every screen at phone and desktop sizes. Writes check-320-report.txt and check-320-shots/. Exit 1 on a finding.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = process.env.CHECK_BASE || 'http://localhost:5174';
const API = process.env.CHECK_API || 'http://localhost:4010';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.CHECK_CDP_PORT || 9348);
const SHOTS = join(ROOT, 'check-320-shots');
const VIEWPORTS = [{ w: 320, h: 568 }, { w: 320, h: 720 }, { w: 375, h: 667 }, { w: 390, h: 844 }, { w: 768, h: 1024, info: true }, { w: 1280, h: 800, wide: true }, { w: 1440, h: 900, wide: true }];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = () => `${6 + Math.floor(Math.random() * 4)}${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;

async function api(method, path, { token, body } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${JSON.stringify(json)}`);
  return json;
}

const STRESS_PHONE = '0000000099';
const STRESS_PASSWORD = 'stress-pass-1234';

// Google and WhatsApp cannot run in a test, so this one step goes straight to the development database: the renter counts as registered.
async function markRegistered(phone) {
  const mysql = (await import(join(ROOT, '..', 'backend', 'node_modules', 'mysql2', 'promise.js'))).default;
  await (await import(join(ROOT, '..', 'backend', 'node_modules', 'dotenv', 'lib', 'main.js'))).default.config({ path: join(ROOT, '..', 'backend', '.env') });
  const c = await mysql.createConnection({ host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT) || 3306, user: process.env.DB_USER, password: process.env.DB_PASSWORD || '', database: process.env.CHECK_DB_NAME || 'rental_saas_test' });
  try { await c.query("UPDATE `user` SET `signup_pending` = 0 WHERE `phone` = ? AND `role` = 'tenant'", [`+91${phone}`]); } finally { await c.end(); }
}

async function seed() {
  let ver = await api('POST', '/auth/login-password', { body: { phone: STRESS_PHONE, password: STRESS_PASSWORD } }).catch((err) => { const m = /409 (.*)$/.exec(err.message); if (!m) throw err; return JSON.parse(m[1]); });
  if (ver.accounts) {
    const acct = ver.accounts.find((a) => a.name === 'Stress Test Owner');
    ver = await api('POST', '/auth/login-password', { body: { phone: STRESS_PHONE, password: STRESS_PASSWORD, ownerAccountPublicId: acct.public_id } });
  }
  const o = ver.token;
  await api('PATCH', '/account/me', { token: o, body: { default_upi_vpa: 'host@okbank', payee_name: 'Check Host PG' } });
  const prop = await api('POST', '/properties', { token: o, body: { name: 'Check PG', type: 'pg' } });
  const floor = await api('POST', `/buildings/${prop.default_building.public_id}/floors`, { token: o, body: { label: 'Ground', sort_order: 0 } });
  const room = await api('POST', `/floors/${floor.floor.public_id}/rooms`, { token: o, body: { name: '101', sharing_type: 'double', capacity: 2, base_rent_paise: 900000 } });
  const phone = rnd();
  const tenant = await api('POST', '/tenants', { token: o, body: { name: 'A Very Long Renter Name For Layout Checking', phone } });
  const tenancy = await api('POST', '/tenancies', { token: o, body: { due_day: 1, tenant_id: tenant.tenant.public_id, bed_id: room.beds[0].public_id, start_date: '2026-01-01' } });
  const enabled = await api('POST', `/tenants/${tenant.tenant.public_id}/app-access/enable`, { token: o, body: {} });
  await api('POST', `/tenancies/${tenancy.tenancy.public_id}/payments`, { token: o, body: { kind: 'rent', amount_paise: 300000, method: 'cash' } });
  await markRegistered(phone);
  const login = await api('POST', '/auth/login-password', { body: { phone, password: enabled.credentials.password, audience: 'tenant' } });
  const t = login.token;
  await api('POST', '/me/requests', { token: t, body: { type: 'maintenance', text: 'The fan in my room makes a loud noise and the light flickers a lot at night' } }).catch(() => null);
  const sub = await fetch(`${API}/api/v1/me/payment-submissions`, { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ utr: '123456789012', amount_paise: 100000 }) });
  void sub;
  const pays = await api('GET', '/me/payments', { token: t });
  return { token: t, paymentId: pays.items[0] && pays.items[0].public_id };
}

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.wait = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && this.wait.has(d.id)) { this.wait.get(d.id)(d); this.wait.delete(d.id); } }; }
  send(method, params = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params })); return new Promise((r) => this.wait.set(id, r)); }
  async eval(expr) { const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : undefined; }
}

// Runs inside the page.
function audit(wide) {
  const vw = window.innerWidth;
  const out = [];
  const de = document.documentElement;
  if (de.scrollWidth > vw + 1) out.push(`page scrolls sideways: scrollWidth ${de.scrollWidth} > ${vw}`);
  const inScroll = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (p.hasAttribute('data-scroll-x') || /(auto|scroll)/.test(s.overflowX)) return true; } return false; };
  for (const el of document.querySelectorAll('body *')) {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || el.closest('.sr-only') || el.closest('[aria-hidden="true"]')) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if ((r.right > vw + 1 || r.left < -1) && !inScroll(el) && !el.closest('.skip-link')) out.push(`clipped: <${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 40)}"> ${Math.round(r.left)}..${Math.round(r.right)} of ${vw}`);
    if ((el.tagName === 'BUTTON' || el.tagName === 'A' && el.classList.contains('btn')) && r.height < 40 && !el.closest('.skip-link')) out.push(`small tap target: ${(el.textContent || '').trim().slice(0, 24)} ${Math.round(r.height)}px`);
    if (out.length > 12) break;
  }
  const side = document.querySelector('.side-nav');
  const bottom = document.querySelector('.bottom-nav');
  const sideShown = side && getComputedStyle(side).display !== 'none' && side.getBoundingClientRect().width > 0;
  const bottomShown = bottom && getComputedStyle(bottom).display !== 'none' && bottom.getBoundingClientRect().height > 0;
  const shell = document.querySelector('.app-shell');
  if (wide && shell && !sideShown) out.push('wide screen has no sidebar');
  if (wide && shell && bottomShown) out.push('wide screen still shows the phone bottom bar');
  if (!wide && vw < 700 && !bottomShown && shell) out.push('phone has no bottom bar');
  const main = document.querySelector('#main');
  if (wide && main && main.getBoundingClientRect().width < 500) out.push(`wide main column is only ${Math.round(main.getBoundingClientRect().width)}px`);
  return out;
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  let data;
  try { data = await seed(); } catch (e) { console.error(`check:320 cannot run: ${e.message}`); process.exit(2); }
  const dir = mkdtempSync(join(tmpdir(), 'tw-chrome-'));
  const chrome = spawn(CHROME, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${dir}`, '--headless=new', '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
  let findings = 0;
  const report = [];
  try {
    let target;
    for (let i = 0; i < 40 && !target; i += 1) { await sleep(250); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ } }
    if (!target) throw new Error('Chrome did not start');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    const cdp = new Cdp(ws);
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: `${WEB}/` });
    await sleep(1500);
    await cdp.eval(`localStorage.setItem('crawlup_tenant_token', ${JSON.stringify(data.token)})`);
    const routes = ['/home', '/dues', '/pay', '/payments', ...(data.paymentId ? [`/payments/${data.paymentId}`] : []), '/bills', '/notices', '/requests', '/profile'];
    for (const vp of VIEWPORTS) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 1, mobile: vp.w < 700 });
      for (const route of ['/', '/login-tenant', ...routes]) {
        const isLogin = route === '/' || route === '/login-tenant';
        if (isLogin) { await cdp.eval(`localStorage.removeItem('crawlup_tenant_token')`); } else { await cdp.eval(`localStorage.setItem('crawlup_tenant_token', ${JSON.stringify(data.token)})`); }
        await cdp.send('Page.navigate', { url: `${WEB}${route}` });
        await sleep(1400);
        const found = (await cdp.eval(`(${audit.toString()})(${Boolean(vp.wide)})`)) || [];
        if (route === '/login-tenant') {
          const stay = await cdp.eval(`location.pathname === '/login-tenant' && !!document.querySelector('.rl-card input[type=tel]')`);
          if (!stay) { found.push('the /login-tenant address did not stay on /login-tenant with the sign in form'); }
          // Same support block, floating WhatsApp button and centered tab labels as the host login (the split screen shell is a copy of owner-web's RoleLoginShell).
          const parity = await cdp.eval(`(() => { const t = document.body.innerText; const tabs = [...document.querySelectorAll('.rl-tab')]; return t.includes('Need help?') && t.includes('Privacy Policy') && t.includes('Terms of Service') && t.includes('By continuing you agree to the Terms and Privacy Policy') && !!document.querySelector('.wa-float') && tabs.every((a) => getComputedStyle(a).justifyContent === 'center'); })()`);
          if (!parity) { found.push('the tenant login lost the support block, the floating WhatsApp button or the centered tab labels'); }
        }
        const label = `${vp.w}x${vp.h} ${route === '/' ? '/login' : route.replace(/[0-9a-f-]{36}/, ':id')}`;
        if (found && found.length) { report.push(`${vp.info ? 'INFO' : 'FAIL'} ${label}\n   ${found.join('\n   ')}`); if (!vp.info) findings += 1; } else report.push(`ok   ${label}`);
        // The sign in page has two more screens inside it: forgot password, and the registration form of a renter who has not registered yet.
        if (isLogin) {
          for (const [name, open] of [['forgot', `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Forgot password'))`]]) {
            await cdp.eval(`(() => { const b = ${open}; if (b) b.click(); return !!b; })()`);
            await sleep(500);
            const more = await cdp.eval(`(${audit.toString()})(${Boolean(vp.wide)})`);
            const l2 = `${vp.w}x${vp.h} ${route === '/' ? '/login' : route} (${name})`;
            if (more && more.length) { report.push(`${vp.info ? 'INFO' : 'FAIL'} ${l2}\n   ${more.join('\n   ')}`); if (!vp.info) findings += 1; } else report.push(`ok   ${l2}`);
          }
        }
        if (vp.w === 320 && vp.h === 568 || vp.wide) {
          const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(SHOTS, `${vp.w}x${vp.h}${route.replace(/[^a-z0-9]+/gi, '_')}.png`), Buffer.from(shot.result.data, 'base64'));
        }
      }
    }
    ws.close();
  } finally { chrome.kill(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
  writeFileSync(join(ROOT, 'check-320-report.txt'), `${report.join('\n')}\n`);
  console.log(report.join('\n'));
  console.log(findings === 0 ? '\ncheck:320 passed' : `\ncheck:320 found ${findings} problem screens`);
  process.exit(findings === 0 ? 0 : 1);
}
main();
