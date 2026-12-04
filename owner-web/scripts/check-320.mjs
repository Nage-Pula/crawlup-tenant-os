#!/usr/bin/env node
// Layout guard for owner-web: 320px is the smallest supported screen and everything must work there.
//
//   npm run check:320                    all states at all viewports
//   npm run check:320 -- --only=rooms    only states whose id matches the regex
//   npm run check:320 -- --vp=320x568    only one viewport
//   npm run check:320 -- --shots         screenshot every state (default: failures only)
//
// Needs, running: the Vite dev server (http://localhost:5173), the backend in development with the stress data
// (cd backend && npm run seed:stress) and a high API rate limit (cd backend && npm run dev:sweep). Node 22 or newer.
// Logs in as the stress owner with the development password once and caches the token in owner-web/.check-320-token.
// Writes owner-web/check-320-report.txt and screenshots to owner-web/check-320-shots/ (both git ignored).
// Exits 1 if any check fails.

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.CHECK_BASE || 'http://localhost:5173';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEBUG_PORT = Number(process.env.CHECK_CDP_PORT || 9347);
const TOKEN_FILE = join(ROOT, '.check-320-token');
const REPORT_FILE = join(ROOT, 'check-320-report.txt');
const SHOT_DIR = join(ROOT, 'check-320-shots');
const STRESS_PHONE = '0000000099';
const STRESS_ACCOUNT = 'Stress Test Owner';
const STRESS_PASSWORD = 'stress-pass-1234'; // development only, set by backend/src/db/seed_stress.js

let VIEWPORTS_EXTRA;
const VIEWPORTS = [
  { w: 320, h: 568 }, { w: 320, h: 720 }, { w: 375, h: 667 }, { w: 390, h: 844 }, { w: 768, h: 1024, info: true },
];
// Wider screens, only used when asked for with --vp (the walk of Brick U4). Information only, like 768x1024.
VIEWPORTS_EXTRA = [{ w: 1024, h: 768, info: true }, { w: 1440, h: 900, info: true }];
// Findings at a viewport marked info are printed in the report but do not fail the run: the 768 size is only
// there to show how the phone fixes behave on a tablet. Wider layouts keep their approved design.

const args = process.argv.slice(2);
const argValue = (name) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1];
const ONLY = argValue('only') ? new RegExp(argValue('only')) : null;
const ONLY_VP = argValue('vp') || null;
const ALL_SHOTS = args.includes('--shots');
const WITH_FLOWS = args.includes('--flows');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const die = (message) => { console.error(`check:320 cannot run: ${message}`); process.exit(2); };

// ---------------------------------------------------------------------------------------------
// The audit that runs inside the page. It is stringified, so it must not use anything from this file.
// ---------------------------------------------------------------------------------------------
function auditPage(opts) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const de = document.documentElement;
  const violations = [];
  const scrollAreas = new Set();
  const seen = new Set();

  const short = (s, n) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const selector = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [];
    if (cls.length) s += `.${cls.join('.')}`;
    const label = el.getAttribute('aria-label') || short(el.textContent, 26);
    return label ? `${s} "${label}"` : s;
  };
  const add = (check, el, detail) => {
    const key = `${check}|${selector(el)}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push({ check, selector: selector(el), detail });
  };
  const style = (el) => getComputedStyle(el);
  const isSvgPart = (el) => el.ownerSVGElement !== null && el.ownerSVGElement !== undefined;
  // The content of a closed <details> is not on screen, even though the browser still reports boxes for it.
  const inClosedDetails = (el) => {
    for (let a = el.parentElement; a; a = a.parentElement) {
      if (a.tagName === 'DETAILS' && !a.open) {
        const summary = a.querySelector(':scope > summary');
        if (!(summary && summary.contains(el))) return true;
      }
    }
    return false;
  };
  const shown = (el) => {
    if (inClosedDetails(el)) return false;
    const cs = style(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const isFixed = (el) => {
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      const p = style(a).position;
      if (p === 'fixed' || p === 'sticky') return true;
    }
    return false;
  };
  const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META']);
  const all = [...document.body.querySelectorAll('*')].filter(
    (el) => !skipTags.has(el.tagName) && !isSvgPart(el) && !el.closest('.sr-only') && !el.classList.contains('skip-link') && shown(el),
  );
  const directText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
  const textual = all.filter((el) => directText(el).length > 0);
  const interactiveSel = 'button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=menuitem], [role=option], [role=link]';
  const interactive = all.filter((el) => el.matches(interactiveSel));

  for (const el of document.querySelectorAll('[data-scroll-x]')) scrollAreas.add(selector(el));

  // 1. page level horizontal scroll
  if (de.scrollWidth > vw) violations.push({ check: 'page-hscroll', selector: 'html', detail: `scrollWidth ${de.scrollWidth} > ${vw}` });
  if (document.body.scrollWidth > vw) violations.push({ check: 'page-hscroll', selector: 'body', detail: `scrollWidth ${document.body.scrollWidth} > ${vw}` });

  // 2. nothing outside the viewport (html, .app-column and .app-shell clip overflow, so scrollWidth alone cannot see it)
  const offending = new Set();
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.right > vw + 0.5 || r.left < -0.5) {
      if (el.closest('[data-scroll-x]')) continue;
      if (el.parentElement && offending.has(el.parentElement)) { offending.add(el); continue; }
      offending.add(el);
      add('outside-viewport', el, `left ${Math.round(r.left)}, right ${Math.round(r.right)} of ${vw}`);
    }
  }

  // 3. clipped text, and ellipsis only with the full text available
  const clipAncestor = (el, axis) => {
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = style(a);
      const v = axis === 'x' ? cs.overflowX : cs.overflowY;
      if (axis === 'x' ? v !== 'visible' : v === 'hidden' || v === 'clip') return a;
    }
    return null;
  };
  for (const el of textual) {
    const cs = style(el);
    if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1) {
      if (cs.textOverflow === 'ellipsis') {
        if (!el.getAttribute('title') && !el.getAttribute('aria-label')) add('ellipsis-without-title', el, `scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}`);
      } else {
        add('clipped-text', el, `scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}`);
      }
    }
    const r = el.getBoundingClientRect();
    const ax = clipAncestor(el, 'x');
    if (ax && !ax.hasAttribute('data-scroll-x') && !ax.classList.contains('app-column') && !ax.classList.contains('app-shell')) {
      const ar = ax.getBoundingClientRect();
      if (r.right > ar.right + 1 || r.left < ar.left - 1) add('clipped-by-container', el, `text box ${Math.round(r.left)}-${Math.round(r.right)} outside ${selector(ax)} ${Math.round(ar.left)}-${Math.round(ar.right)}`);
    }
    const ay = clipAncestor(el, 'y');
    if (ay) {
      const ar = ay.getBoundingClientRect();
      if (r.bottom > ar.bottom + 1 || r.top < ar.top - 1) add('clipped-vertical', el, `text box ${Math.round(r.top)}-${Math.round(r.bottom)} outside ${selector(ay)}`);
    }
  }

  if (opts.light) {
    // 200 percent zoom: only blocking problems. Content must stay reachable by vertical scroll.
    const flowBottom = Math.max(0, ...all.filter((el) => !isFixed(el)).map((el) => el.getBoundingClientRect().bottom + window.scrollY));
    if (flowBottom > de.scrollHeight + 2) violations.push({ check: 'unreachable-by-scroll', selector: 'html', detail: `content ends at ${Math.round(flowBottom)}, scrollHeight ${de.scrollHeight}` });
    return { violations, scrollAreas: [...scrollAreas] };
  }

  // 4. overlap. While a sheet or dialog is open the page behind it is covered by its backdrop, so only
  // elements inside the same modal (or both outside any modal) are compared.
  // Part of an element that sits outside its data-scroll-x area is clipped, so it cannot overlap anything
  const visibleRect = (el) => {
    const r = el.getBoundingClientRect();
    const area = el.closest('[data-scroll-x]');
    if (!area || area === el) return r;
    const ar = area.getBoundingClientRect();
    const left = Math.max(r.left, ar.left);
    const right = Math.min(r.right, ar.right);
    return { left, right: Math.max(left, right), top: r.top, bottom: r.bottom };
  };
  const modalOf = (el) => el.closest('[aria-modal="true"], .sheet-backdrop');
  const inter = (a, b) => {
    const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return x > 2 && y > 2 ? x * y : 0;
  };
  for (let i = 0; i < interactive.length; i += 1) {
    for (let j = i + 1; j < interactive.length; j += 1) {
      const a = interactive[i];
      const b = interactive[j];
      if (a.contains(b) || b.contains(a)) continue;
      if (a.closest('[data-overlap-ok]') || b.closest('[data-overlap-ok]')) continue;
      if (isFixed(a) !== isFixed(b)) continue;
      if (modalOf(a) !== modalOf(b)) continue;
      if (inter(visibleRect(a), visibleRect(b)) > 0) add('overlap-interactive', a, `with ${selector(b)}`);
    }
  }
  const parents = new Set(all.map((el) => el.parentElement).filter(Boolean));
  for (const parent of parents) {
    if (parent.closest('[data-overlap-ok]')) continue;
    const kids = [...parent.children].filter((k) => {
      if (skipTags.has(k.tagName) || isSvgPart(k) || !shown(k) || k.hasAttribute('data-overlap-ok') || k.classList.contains('skip-link')) return false;
      const pos = style(k).position;
      if (pos === 'absolute' || pos === 'fixed') return false;
      if (style(k).display === 'inline') return false;
      return k.textContent.trim().length > 0 || k.matches(interactiveSel);
    });
    for (let i = 0; i < kids.length; i += 1) {
      for (let j = i + 1; j < kids.length; j += 1) {
        if (inter(kids[i].getBoundingClientRect(), kids[j].getBoundingClientRect()) > 16) add('overlap-text', kids[i], `with ${selector(kids[j])}`);
      }
    }
  }

  // Blocks marked data-overlap-ok may share space with a sibling on purpose (a card tucked under a hero),
  // but their own content must still stay clear of that sibling.
  for (const block of document.querySelectorAll('[data-overlap-ok]')) {
    if (!shown(block) || !block.parentElement) continue;
    const sibs = [...block.parentElement.children].filter((k) => k !== block && shown(k) && !['absolute', 'fixed'].includes(style(k).position) && !k.hasAttribute('data-overlap-ok'));
    const leaves = [...block.querySelectorAll('*')].filter((k) => shown(k) && !isSvgPart(k) && (directText(k).length > 0 || k.matches(interactiveSel)));
    for (const leaf of leaves) {
      for (const sib of sibs) {
        if (inter(leaf.getBoundingClientRect(), sib.getBoundingClientRect()) > 16) add('overlap-text', leaf, `hero content under ${selector(sib)}`);
      }
    }
  }

  // Intentional scroll areas must show an edge cue when they really scroll
  for (const area of document.querySelectorAll('[data-scroll-x]')) {
    if (area.scrollWidth > area.clientWidth + 2 && area.getAttribute('data-fade-end') === null) add('scroll-area-no-cue', area, 'scrolls sideways but has no edge fade or arrow');
  }

  // 5. tap targets of at least 44 by 44
  for (const el of interactive) {
    if (el.closest('[data-tap-ok]')) continue;
    const cs = style(el);
    let w = 0;
    let h = 0;
    if (cs.display === 'inline') {
      for (const r of el.getClientRects()) { w = Math.max(w, r.width); h = Math.max(h, r.height); }
    } else {
      const r = el.getBoundingClientRect();
      w = r.width;
      h = r.height;
    }
    if (w < 43.5 || h < 43.5) add('tap-target', el, `${Math.round(w)}x${Math.round(h)}`);
  }

  // 7. text size
  for (const el of textual) {
    const fs = parseFloat(style(el).fontSize);
    if (fs < 11) add('font-size<11', el, `${fs}px`);
    else if (fs < 14 && directText(el).length >= 25) add('body-text<14', el, `${fs}px, "${short(directText(el), 30)}"`);
  }
  for (const el of all.filter((e) => e.matches('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select, textarea'))) {
    const fs = parseFloat(style(el).fontSize);
    if (fs < 16) add('input-font<16', el, `${fs}px`);
  }

  // 9. Telugu glyphs need room
  for (const el of textual) {
    if (!/[ఀ-౿]/.test(directText(el))) continue;
    const cs = style(el);
    const fs = parseFloat(cs.fontSize);
    const lh = parseFloat(cs.lineHeight);
    const ratio = Number.isNaN(lh) ? 1.2 : lh / fs;
    if (ratio < 1.3) add('telugu-line-height', el, `line height ${ratio.toFixed(2)} x font size`);
    if ((cs.overflowY === 'hidden' || cs.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 1) add('telugu-clipped', el, `scrollHeight ${el.scrollHeight} > ${el.clientHeight}`);
  }

  // 8. forms: focus each field, nothing shifts sideways, field and label stay visible
  if (opts.forms) {
    const fields = all.filter((el) => el.matches('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea')).slice(0, 14);
    for (const el of fields) {
      el.focus();
      const r = el.getBoundingClientRect();
      if (window.scrollX !== 0 || de.scrollLeft !== 0) add('form-shifts-sideways', el, `scrollX ${window.scrollX}`);
      if (r.left < -0.5 || r.right > vw + 0.5) add('form-field-outside', el, `left ${Math.round(r.left)}, right ${Math.round(r.right)}`);
      const label = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
      if (label) {
        const lr = label.getBoundingClientRect();
        if (lr.left < -0.5 || lr.right > vw + 0.5) add('form-label-outside', label, `left ${Math.round(lr.left)}, right ${Math.round(lr.right)}`);
      }
      el.blur();
    }
    window.scrollTo(0, 0);
  }

  // 6. fixed bars never cover the last interactive element
  if (opts.bottom) {
    window.scrollTo({ top: de.scrollHeight, behavior: 'instant' }); // instant: the showcase sets smooth scrolling, which would still be moving when we measure
    const last = interactive
      .filter((el) => !isFixed(el))
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .sort((a, b) => b.r.bottom - a.r.bottom)
      .slice(0, 3);
    for (const { el, r } of last) {
      if (r.bottom > vh + 0.5) { add('last-element-unreachable', el, `bottom ${Math.round(r.bottom)} of ${vh}`); continue; }
      for (const y of [r.top + r.height / 2, r.bottom - 2]) {
        const top = document.elementFromPoint(r.left + r.width / 2, y);
        if (top && top !== el && !el.contains(top) && !top.contains(el)) { add('covered-by-fixed', el, `covered by ${selector(top)}`); break; }
      }
    }
    window.scrollTo(0, 0);
  }

  return { violations, scrollAreas: [...scrollAreas] };
}
const AUDIT_SOURCE = auditPage.toString();

// ---------------------------------------------------------------------------------------------
// Chrome and the DevTools protocol
// ---------------------------------------------------------------------------------------------
if (!existsSync(CHROME)) die(`Chrome not found at ${CHROME}. Set CHROME_PATH.`);
if (typeof WebSocket === 'undefined') die('this script needs Node 22 or newer (global WebSocket).');

async function checkServers() {
  let res;
  try { res = await fetch(`${BASE}/`); } catch { die(`the dev server is not running at ${BASE}. Start it with: cd owner-web && npm run dev`); }
  if (!res.ok) die(`the dev server answered ${res.status}`);
  let api;
  try { api = await fetch(`${BASE}/api/v1/auth/me`); } catch { die('the backend is not reachable through the dev server proxy. Start it with: cd backend && npm run dev:sweep'); }
  if (api.status === 429) die('the backend is rate limiting (429). Restart it with: cd backend && npm run dev:sweep');
  const policy = api.headers.get('ratelimit-policy') || '';
  const limit = Number((/^(\d+);/.exec(policy) || [])[1] || 0);
  if (limit && limit < 5000) die(`the API limit is ${limit} requests per window, too low for the sweep. Restart the backend with: cd backend && npm run dev:sweep`);
}

async function getToken() {
  const call = async (method, path, token, body) => {
    const r = await fetch(`${BASE}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  if (existsSync(TOKEN_FILE)) {
    const cached = readFileSync(TOKEN_FILE, 'utf8').trim();
    const me = await call('GET', '/auth/me', cached);
    if (me.status === 200 && me.body.account && me.body.account.name === STRESS_ACCOUNT) return cached;
  }
  let ver = await call('POST', '/auth/login-password', null, { phone: STRESS_PHONE, password: STRESS_PASSWORD });
  if (ver.status === 409) {
    const account = ver.body.accounts.find((a) => a.name === STRESS_ACCOUNT);
    if (!account) die(`the phone has no account named "${STRESS_ACCOUNT}". Run: cd backend && npm run seed:stress`);
    ver = await call('POST', '/auth/login-password', null, { phone: STRESS_PHONE, password: STRESS_PASSWORD, ownerAccountPublicId: account.public_id });
  }
  if (ver.status !== 200 || !ver.body.token) die(`login as the stress owner failed (${ver.status}). Run: cd backend && npm run seed:stress (it sets the development password ${STRESS_PASSWORD})`);
  writeFileSync(TOKEN_FILE, ver.body.token, { mode: 0o600 });
  return ver.body.token;
}

async function launchChrome() {
  const profile = mkdtempSync(join(tmpdir(), 'check320-'));
  const child = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 60; i += 1) {
    try { if ((await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).ok) break; } catch { /* not up yet */ }
    await sleep(250);
  }
  const cleanup = () => { try { child.kill(); } catch { /* gone */ } try { rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ } };
  process.on('exit', cleanup);
  return { child, cleanup };
}

async function connect() {
  const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const pending = new Map();
  const mocks = [];
  const send = (method, params = {}) => new Promise((res) => { id += 1; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  ws.onmessage = async (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); return; }
    if (d.method === 'Fetch.requestPaused') {
      const { requestId, request } = d.params;
      const path = new URL(request.url).pathname.replace(/^.*\/api\/v1/, '');
      const mock = mocks.find((x) => x.method === request.method && x.path.test(path));
      if (!mock) { await send('Fetch.continueRequest', { requestId }); return; }
      if (mock.delay) await sleep(mock.delay);
      await send('Fetch.fulfillRequest', {
        requestId,
        responseCode: mock.status,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(mock.body ?? {})).toString('base64'),
      });
    }
  };
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || 'evaluate failed');
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*', requestStage: 'Request' }] });
  return { ws, send, ev, mocks };
}

// ---------------------------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------------------------
const PROPS = {
  hostel: 'Sri Venkateswara Sai Residency Boys Hostel Near Kukatpally Metro Station',
  longword: 'Pneumonoultramicroscopicsilicovolcanoconiosisresidencywestwingextensionblock',
  apartments: 'Stress Apartments',
  mixed: 'Stress Mixed Block',
  commercial: 'Stress Commercial Complex Near Kukatpally Metro Station Parking Level',
  coworking: 'Stress Coworking',
  nofloors: 'Stress Empty Property No Floors Yet',
  emptyfloor: 'Stress Empty Floor Property',
  telugu: 'శ్రీ వేంకటేశ్వర సాయి రెసిడెన్సీ బాయ్స్ హాస్టల్',
};
const LONG_ACCOUNTS = [
  { public_id: 'a1', name: 'Sri Venkateswara Sai Residency Boys Hostel Near Kukatpally Metro Station', role: 'owner' },
  { public_id: 'a2', name: 'Pneumonoultramicroscopicsilicovolcanoconiosisresidencywestwingextension', role: 'staff' },
  { public_id: 'a3', name: 'శ్రీ వేంకటేశ్వర సాయి రెసిడెన్సీ', role: 'owner' },
];
const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

// Throws when the condition does not become true: a failed assertion shows up as a state-setup finding.
const must = async (c, cond, message) => { if (!(await c.until(cond, 8000))) throw new Error(message); };

function buildStates(withFlows = false) {
  const S = [];
  const add = (id, opts, setup) => S.push({ id, opts, setup });

  // public screens
  // The signed out address "/" is the Tenant OS showcase (src/tenantos). Install steps now live only in Account.
  add('home', { auth: false }, async (c) => { await c.open('/', { auth: false }); await must(c, `document.body.innerText.includes('CrawlUP Tenant OS')`, 'The Tenant OS showcase did not show'); });
  add('login:from-home', { auth: false, forms: true }, async (c) => {
    await c.open('/', { auth: false }); await c.click('Host Login');
    await must(c, `location.pathname.endsWith('/login-host') && !document.body.innerText.includes('Next')`, 'Host Login on the showcase did not open the login screen');
    await c.sleep(300);
  });
  // Tenant Login is the same domain address /login-tenant; it hands the renter to the renter app, so here only the link is checked.
  add('tenant-login-link', { auth: false, forms: true }, async (c) => { await c.open('/login', { auth: false }); await must(c, `[...document.querySelectorAll('a')].some((a) => a.textContent.trim() === 'Tenant Login' && a.getAttribute('href').endsWith('/login-tenant'))`, 'Tenant Login does not point at /login-tenant on this domain'); });
  add('login', { auth: false, forms: true }, async (c) => { await c.open('/login', { auth: false }); });
  add('login-host', { auth: false, forms: true }, async (c) => {
    await c.open('/login-host', { auth: false });
    await must(c, `Boolean(document.querySelector('.auth-shell .auth-shell-card'))`, 'login-host did not render inside AuthLayout');
  });
  add('login-validation', { auth: false }, async (c) => { await c.open('/login', { auth: false }); await c.type('input[type=tel]', '5'); });
  add('login-password', { auth: false, forms: true }, async (c) => { await c.open('/login', { auth: false }); await c.type('input[type=password]', 'secret-password'); await c.click('Show password'); });
  add('login-error', { auth: false }, async (c) => {
    c.mock('POST', /login-password/, 401, { error: 'invalid credentials' });
    await c.open('/login', { auth: false });
    await c.type('input[type=tel]', '9876543210'); await c.type('input[type=password]', 'wrong-password'); await c.click('Log in');
    await c.until(`document.body.innerText.includes('Incorrect phone number or password')`);
  });
  add('login-account-picker', { auth: false }, async (c) => {
    c.mock('POST', /login-password/, 409, { error: 'multiple accounts', accounts: LONG_ACCOUNTS });
    await c.open('/login', { auth: false });
    await c.type('input[type=tel]', '9876543210'); await c.type('input[type=password]', 'a-password'); await c.click('Log in');
    await c.until(`document.body.innerText.includes('Choose an account')`);
  });
  const toSecond = async (c, methods) => {
    c.mock('POST', /login-password/, 200, { second_factor_required: true, methods, challenge: 'test-challenge', expires_in_seconds: 600 });
    await c.open('/login', { auth: false });
    await c.type('input[type=tel]', '9876543210'); await c.type('input[type=password]', 'a-password'); await c.click('Log in');
    await c.until(`document.body.innerText.includes('One more step')`);
    await c.sleep(300);
  };
  add('login-second-both', { auth: false, forms: true }, async (c) => { await toSecond(c, ['whatsapp_otp', 'totp']); });
  add('login-second-app', { auth: false, forms: true }, async (c) => { await toSecond(c, ['totp']); await must(c, `document.body.innerText.includes('authenticator app')`, 'the app code step did not show'); });
  add('login-second-whatsapp-sent', { auth: false, forms: true }, async (c) => {
    await toSecond(c, ['whatsapp_otp']);
    c.mock('POST', /second-factor\/send/, 200, { sent: true, method: 'whatsapp_otp', expiresInSeconds: 600, resendAfterSeconds: 45 });
    await c.click('Send the code'); await c.until(`document.body.innerText.includes('Code from WhatsApp')`);
  });
  add('login-second-error', { auth: false }, async (c) => {
    await toSecond(c, ['totp']); c.mock('POST', /second-factor\/verify/, 401, { error: 'invalid or expired code' });
    await c.type('input[autocomplete=one-time-code]', '123456'); await c.click('Confirm and log in'); await c.until(`document.body.innerText.includes('incorrect or has expired')`);
  });
  add('forgot-password', { auth: false, forms: true }, async (c) => { await c.open('/forgot-password', { auth: false }); });
  add('forgot-password-whatsapp', { auth: false, forms: true }, async (c) => {
    c.mock('POST', /forgot-password\/start/, 200, { requested: true, method: 'whatsapp_otp', alternative: 'authenticator', expiresInSeconds: 300, resendAfterSeconds: 45 });
    await c.open('/forgot-password', { auth: false }); await c.type('input[type=tel]', '9876543210'); await c.click('Continue');
    await c.until(`document.body.innerText.includes('Check WhatsApp')`);
  });
  add('forgot-password-app', { auth: false, forms: true }, async (c) => {
    c.mock('POST', /forgot-password\/start/, 200, { requested: true, method: 'authenticator', expiresInSeconds: 0 });
    await c.open('/forgot-password', { auth: false }); await c.type('input[type=tel]', '9876543210'); await c.click('Continue');
    await c.until(`document.body.innerText.includes('Use your authenticator app')`);
  });
  add('register-google', { auth: false, forms: true }, async (c) => {
    c.mock('GET', /auth\/config/, 200, { google: { enabled: false, oauthClient: null }, whatsapp: { configured: true } });
    await c.open('/register', { auth: false }); await c.until(`document.body.innerText.includes('Create Account') && !document.body.innerText.includes('Sign up needs Google')`);
  });
  add('platform-login', { auth: false, forms: true }, async (c) => { await c.open('/platform', { auth: false }); await must(c, `document.body.innerText.includes('CrawlUP Platform')`, 'the platform sign in did not show'); });
  add('platform-login-error', { auth: false, forms: true }, async (c) => {
    c.mock('POST', /platform\/auth\/login/, 401, { error: 'invalid credentials' });
    await c.open('/platform', { auth: false }); await c.type('input[autocomplete=username]', 'admin@example.com'); await c.type('input[type=password]', 'a-password'); await c.type('input[autocomplete=one-time-code]', '123456'); await c.click('Sign in');
    await c.until(`document.body.innerText.includes('Those details are not right')`);
  });
  add('platform-forgot', { auth: false, forms: true }, async (c) => {
    await c.open('/platform', { auth: false }); await c.click('Forgot password?');
    await c.until(`document.body.innerText.includes('Set the new password')`);
  });

  // Platform screens (the staff area keeps its own token in sessionStorage; the API is mocked, only the layout is checked).
  const platformOpen = async (c, path) => {
    await c.open('/login', { auth: false });
    await c.ev(`sessionStorage.setItem('crawlup_platform_token', 'layout-check')`);
    await c.open(path, { auth: false });
  };
  const PLAT_LOG = (i, level) => ({ id: `00000000-0000-0000-0000-00000000010${i}`, level, source: i % 2 ? 'whatsapp' : 'auth', event_code: 'whatsapp.otp_send_failed_with_a_long_event_code', message: 'A very long message that must wrap inside the card on the smallest phone without any sideways scroll at all, even with averyveryveryveryverylongwordinit', http_method: 'POST', route_path: '/api/v1/auth/forgot-password/start-with-a-long-path', status_code: 502, duration_ms: 812, request_id: '00000000-0000-0000-0000-000000000abc', metadata: { purpose: 'reset_password', note: 'x'.repeat(60) }, created_at: '2026-12-01T09:30:00.000Z', subscription: { public_id: '00000000-0000-0000-0000-000000000901', name: 'వెంకట సత్యనారాయణ మూర్తి చిట్టిబాబు PG' }, tenant: { public_id: '00000000-0000-0000-0000-000000000902', name_masked: 'L**** N********' }, user: { public_id: '00000000-0000-0000-0000-000000000903', role: 'owner', name_masked: 'V**** S*****' }, property: { public_id: '00000000-0000-0000-0000-000000000904', name: 'A Property With A Really Long Name Hostel' } });
  const LOGS = { items: [PLAT_LOG(1, 'error'), PLAT_LOG(2, 'warn'), PLAT_LOG(3, 'info')], total: 120, page: 1, limit: 50, counts: { info: 60, warn: 40, error: 19, critical: 1 }, options: { levels: ['info', 'warn', 'error', 'critical'], sources: ['api', 'auth'] } };
  add('platform-logs', { auth: false, forms: true }, async (c) => {
    c.mock('GET', /platform\/logs/, 200, LOGS);
    await platformOpen(c, '/platform/logs'); await must(c, `document.body.innerText.includes('Apply filters') && document.body.innerText.includes('120 lines')`, 'the platform log viewer did not show');
  });
  add('platform-logs-open', { auth: false }, async (c) => {
    c.mock('GET', /platform\/logs/, 200, LOGS);
    await platformOpen(c, '/platform/logs'); await must(c, `document.body.innerText.includes('120 lines')`, 'no log lines');
    await c.click('whatsapp.otp_send_failed_with_a_long_event_code'); await c.until(`document.body.innerText.includes('Request id')`);
  });
  const DETAIL = { account: { public_id: '00000000-0000-0000-0000-000000000901', name: 'వెంకట సత్యనారాయణ మూర్తి చిట్టిబాబు PG', plan: 'trial', status: 'active', created_at: '2026-11-01T00:00:00.000Z', trial_ends_at: '2026-12-31T00:00:00.000Z', limits: {}, feature_flags: {}, counts: { properties: 9, units: 18, tenants: 32, active_tenancies: 30, users: 3 } }, users: [{ public_id: '00000000-0000-0000-0000-000000000903', name: 'Owner', role: 'owner', status: 'active', phone_masked: '******0099', authenticator_confirmed: false, google_linked: true, signup_pending: false }], properties: [], registration: null, recent_audit: [], options: { plans: ['free', 'trial', 'pro', 'enterprise'], statuses: ['active', 'suspended'], feature_flags: ['ocr'], limits: ['max_properties'] } };
  // A modal covers the page behind it on purpose, so this state does not run the covered-by-fixed check of the form walk.
  add('platform-account-delete', { auth: false, skipBottom: true }, async (c) => {
    c.mock('GET', /platform\/accounts\/00000000/, 200, DETAIL);
    await platformOpen(c, '/platform/accounts/00000000-0000-0000-0000-000000000901'); await must(c, `document.body.innerText.includes('Delete this subscription')`, 'the account page did not show');
    await c.click('Delete this subscription'); await c.until(`document.body.innerText.includes('permanently deletes')`);
  });

  // data screens for every kind of property
  const homeProps = ['hostel', 'longword', 'apartments', 'mixed', 'nofloors', 'emptyfloor', 'telugu'];
  for (const p of homeProps) add(`home:${p}`, { property: p, zoom: p === 'mixed' || p === 'hostel' }, async (c) => { await c.open('/home', { property: p }); });
  for (const p of homeProps) add(`rooms:${p}`, { property: p, zoom: p === 'hostel' }, async (c) => { await c.open('/rooms', { property: p }); });
  add('rooms:hostel:floor-12', { property: 'hostel' }, async (c) => { await c.open('/rooms', { property: 'hostel' }); await c.click('Floor 12'); });
  add('rooms:hostel:add-floor', { property: 'hostel', forms: true }, async (c) => { await c.open('/rooms', { property: 'hostel' }); await c.click('+ Add floor'); await c.until(`document.body.innerText.includes('Floor name')`); });
  add('rooms:apartments:flat-card', { property: 'apartments' }, async (c) => { await c.open('/rooms', { property: 'apartments' }); });
  // The add screen offers exactly the unit kinds the backend lists in allowed_units for the property type.
  const kindsShown = (c) => c.ev(`(() => {
    const seg = document.querySelector('[aria-labelledby="kind-label"]');
    if (seg) return [...seg.querySelectorAll('button')].map((b) => b.textContent.trim());
    const label = [...document.querySelectorAll('label')].find((l) => l.textContent.trim() === 'What are you adding?');
    if (!label) return [];
    return [...document.getElementById(label.getAttribute('for')).options].map((o) => o.textContent.trim());
  })()`);
  const expectKinds = async (c, want) => {
    const got = await kindsShown(c);
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`add screen offers ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  };
  const setSelect = (c, optionValue) => c.ev(`(() => { const s = [...document.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === ${JSON.stringify(optionValue)})); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(optionValue)}); s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  add('rooms-add:beds', { property: 'hostel', forms: true, zoom: true }, async (c) => { await c.open('/rooms/add', { property: 'hostel' }); await expectKinds(c, []); });
  add('rooms-add:flat', { property: 'apartments', forms: true, zoom: true }, async (c) => { await c.open('/rooms/add', { property: 'apartments' }); await expectKinds(c, []); });
  add('rooms-add:mixed', { property: 'mixed', forms: true }, async (c) => {
    await c.open('/rooms/add', { property: 'mixed' });
    await expectKinds(c, ['Shop', 'Office', 'Whole flat', 'Beds in a room', 'Whole house']);
  });
  add('rooms-add:commercial', { property: 'commercial', forms: true }, async (c) => { await c.open('/rooms/add', { property: 'commercial' }); await expectKinds(c, ['Shop', 'Office']); });
  add('rooms-add:commercial-sqft', { property: 'commercial', forms: true }, async (c) => {
    await c.open('/rooms/add', { property: 'commercial' });
    await c.click('Office');
    await setSelect(c, 'per_sqft');
    await c.sleep(200);
    await c.type('input[placeholder="95"]', '99999');
    await c.type('input[placeholder="1050"]', '100000');
  });
  add('rooms-add:coworking', { property: 'coworking', forms: true }, async (c) => {
    await c.open('/rooms/add', { property: 'coworking' });
    await expectKinds(c, ['Desk hall', 'Cabin', 'Office']);
  });
  // "Charge GST on this unit": use the property setting (default), on or off. The bill preview only shows when GST resolves to on.
  const gstButton = (c, label) => c.ev(`(() => { const b = [...document.querySelectorAll('.gst-seg button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return 'not found'; b.click(); return 'ok'; })()`);
  add('rooms-add:gst-inherit-off', { property: 'commercial', forms: true }, async (c) => {
    c.mock('GET', /\/config$/, 200, { config: { gst_enabled: false, gst_rate_bps: 0, escalation_enabled: false, escalation_pct_bps: 0, escalation_cycle_months: 12, proration_enabled: true, unit_label: null, unit_label_plural: null, upi_vpa: null, upi_payee_name: null, updated_at: '2026-01-01T00:00:00.000Z' }, allowed_units: [] });
    await c.open('/rooms/add', { property: 'commercial' });
    await c.type('input[placeholder="18000"]', '85000'); await c.sleep(200);
    await must(c, `document.body.innerText.includes('Charge GST on this unit') && document.body.innerText.includes('GST is off for this property') && !document.querySelector('.gst-line')`, 'with the property GST off and the default choice there must be no GST preview');
    await must(c, `document.querySelector('.gst-seg button[aria-pressed=true]').textContent.trim() === 'Use property setting'`, 'the default choice must be Use property setting');
  });
  add('rooms-add:gst-inherit-on', { property: 'commercial', forms: true }, async (c) => {
    c.mock('GET', /\/config$/, 200, { config: { gst_enabled: true, gst_rate_bps: 1200, escalation_enabled: false, escalation_pct_bps: 0, escalation_cycle_months: 12, proration_enabled: true, unit_label: null, unit_label_plural: null, upi_vpa: null, upi_payee_name: null, updated_at: '2026-01-01T00:00:00.000Z' }, allowed_units: [] });
    await c.open('/rooms/add', { property: 'commercial' });
    await c.type('input[placeholder="18000"]', '85000'); await c.sleep(250);
    await must(c, `document.body.innerText.includes('GST 12% is on for this property') && !!document.querySelector('.gst-line') && document.querySelector('.gst-line').textContent.includes('GST 12%')`, 'with the property GST on and the default choice the preview must show 12 percent');
  });
  add('rooms-add:gst-on', { property: 'commercial', forms: true }, async (c) => {
    c.mock('GET', /\/config$/, 200, { config: { gst_enabled: false, gst_rate_bps: 0, escalation_enabled: false, escalation_pct_bps: 0, escalation_cycle_months: 12, proration_enabled: true, unit_label: null, unit_label_plural: null, upi_vpa: null, upi_payee_name: null, updated_at: '2026-01-01T00:00:00.000Z' }, allowed_units: [] });
    await c.open('/rooms/add', { property: 'commercial' });
    await c.type('input[placeholder="18000"]', '85000');
    await gstButton(c, 'On'); await c.sleep(250);
    await must(c, `document.querySelector('.chip-wrap .chip[aria-pressed=true]') && document.querySelector('.chip-wrap .chip[aria-pressed=true]').textContent.trim() === '18%' && !!document.querySelector('.gst-line') && document.querySelector('.gst-line').textContent.includes('= ₹')`, 'choosing On must pre select 18 percent and show rent plus GST equals total');
  });
  add('rooms-add:gst-off', { property: 'commercial', forms: true }, async (c) => {
    c.mock('GET', /\/config$/, 200, { config: { gst_enabled: true, gst_rate_bps: 1800, escalation_enabled: false, escalation_pct_bps: 0, escalation_cycle_months: 12, proration_enabled: true, unit_label: null, unit_label_plural: null, upi_vpa: null, upi_payee_name: null, updated_at: '2026-01-01T00:00:00.000Z' }, allowed_units: [] });
    await c.open('/rooms/add', { property: 'commercial' });
    await c.type('input[placeholder="18000"]', '85000');
    await gstButton(c, 'Off'); await c.sleep(250);
    await must(c, `!document.querySelector('.gst-line') && document.body.innerText.includes('No GST on this unit')`, 'choosing Off must hide the GST preview');
  });
  add('rooms-add:flat-other-bhk', { property: 'apartments', forms: true }, async (c) => {
    await c.open('/rooms/add', { property: 'apartments' });
    await c.ev(`(() => { const s = [...document.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === 'OTHER')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'OTHER'); s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
    await c.sleep(200);
  });
  add('rooms-add:flat-long-values', { property: 'apartments', forms: true }, async (c) => {
    await c.open('/rooms/add', { property: 'apartments' });
    await c.type('input[placeholder="301"]', 'Flat 302 Tower B Premium Corner Sea Facing Penthouse Suite');
    await c.type('input[placeholder="1050"]', '100000');
    await c.type('input[placeholder="18000"]', '12345678');
    for (let i = 0; i < 19; i += 1) await c.click('More occupants');
  });
  add('rooms-add:validation', { property: 'apartments' }, async (c) => { await c.open('/rooms/add', { property: 'apartments' }); await c.click('Save flat'); await c.sleep(300); });
  add('rooms-add:no-floor', { property: 'nofloors' }, async (c) => { await c.open('/rooms/add', { property: 'nofloors' }); });
  // Brick T2 states for rent, tenants and tenancies come further down.
  add('reports', {}, async (c) => { await c.open('/reports'); });
  add('reports:range', {}, async (c) => { await c.open('/reports'); await c.ev(`(() => { const b = [...document.querySelectorAll('.chips button')].pop(); if (b) b.click(); return 1; })()`); });

  // ---- Brick T2: tenants, assigning, payments, receipts, rent, activity -------------------------------------------------------
  // These read the real stress data (npm run seed:stress builds it with tenants and bills). Nothing is saved by the states.
  const firstTenant = async (c, q) => { const r = await c.api('GET', `/tenants?q=${encodeURIComponent(q)}&limit=5`); if (!r.body || !r.body.tenants || !r.body.tenants[0]) throw new Error(`no stress tenant like ${q}`); return r.body.tenants[0]; };
  const tenancyOf = async (c, q) => { const t = await firstTenant(c, q); return { tenant: t, tenancy: t.current_tenancy }; };
  const firstPayment = async (c, q) => { const r = await c.api('GET', `/payments?${q}limit=1`); if (!r.body || !r.body.payments || !r.body.payments[0]) throw new Error('no stress payment'); return r.body.payments[0]; };
  const nowrap = { skipBottom: true };

  add('t2:tenants', { zoom: true }, async (c) => { await c.open('/tenants'); await must(c, `document.body.innerText.includes('Tenants')`, 'tenants did not show'); });
  add('t2:tenants:property', { property: 'hostel' }, async (c) => { await c.open('/tenants', { property: 'hostel' }); });
  add('t2:tenants:archived-empty', {}, async (c) => { await c.open('/tenants'); await c.click('Archived'); await must(c, `document.body.innerText.includes('No archived tenants')`, 'the empty archived state did not show'); });
  add('t2:tenants:search-none', {}, async (c) => { await c.open('/tenants'); await c.type('input[aria-label="Search tenants by name or phone"]', 'zzzqqq'); await must(c, `document.body.innerText.includes('No tenant found')`, 'the no match state did not show'); });
  add('t2:tenants:empty', {}, async (c) => { c.mock('GET', /^\/tenants/, 200, { tenants: [], next_cursor: null }); await c.open('/tenants'); await must(c, `document.body.innerText.includes('No tenants yet')`, 'the empty state did not show'); });
  add('t2:tenants:staff', {}, async (c) => { c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); await c.open('/tenants'); await c.sleep(300); });
  add('t2:tenant:flat-family', { zoom: true }, async (c) => { await c.open('/tenants'); const x = await tenancyOf(c, 'Big Family'); await c.open(`/tenants/${x.tenant.public_id}`); await must(c, `document.body.innerText.includes('People living here')`, 'the occupants card did not show'); });
  add('t2:tenant:overdue-pg', {}, async (c) => { await c.open('/tenants'); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenants/${x.tenant.public_id}`); await must(c, `document.body.innerText.includes('Rent and charges')`, 'the ledger did not show'); });
  add('t2:tenant:shop-gst', {}, async (c) => { await c.open('/tenants'); const x = await tenancyOf(c, 'Shop Tenant'); await c.open(`/tenants/${x.tenant.public_id}`); await must(c, `document.body.innerText.includes('GSTIN')`, 'the shop tenant details did not show'); });
  add('t2:tenant:staff', {}, async (c) => {
    await c.open('/tenants'); const x = await tenancyOf(c, 'Big Family');
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    await c.open(`/tenants/${x.tenant.public_id}`); await must(c, `document.body.innerText.includes('Rent and charges')`, 'the ledger did not show for staff');
    await must(c, `!document.body.innerText.includes('End tenancy') && !document.body.innerText.includes('Change rent') && !document.body.innerText.includes('Archive tenant')`, 'owner only actions are visible to staff');
  });
  add('t2:tenant:not-found', {}, async (c) => { await c.open('/tenants/00000000-0000-4000-8000-000000000000'); await must(c, `document.body.innerText.includes('Tenant not found')`, 'not found did not show'); });

  add('t2:add-tenant', { property: 'hostel', forms: true }, async (c) => { await c.open('/tenants/new', { property: 'hostel' }); await must(c, `!document.body.innerText.includes('GSTIN')`, 'GSTIN is asked for a PG'); });
  add('t2:add-tenant:commercial', { property: 'commercial', forms: true }, async (c) => { await c.open('/tenants/new', { property: 'commercial' }); await must(c, `document.body.innerText.includes('GSTIN') && document.body.innerText.includes('Business name')`, 'business fields are missing for a commercial property'); });
  add('t2:add-tenant:errors', { property: 'hostel' }, async (c) => { await c.open('/tenants/new', { property: 'hostel' }); await c.fill('ID proof', 'aadhaar'); await c.click('Save tenant'); await must(c, `document.body.innerText.includes('Enter the tenant name') && document.body.innerText.includes('10 digit') && document.body.innerText.includes('last 4')`, 'the form errors did not show'); });
  add('t2:add-tenant:server-error', { property: 'hostel' }, async (c) => {
    c.mock('POST', /^\/tenants$/, 409, { error: 'a tenant with this phone number already exists' });
    await c.open('/tenants/new', { property: 'hostel' }); await c.fill('Full name', 'T2 Walk Dup'); await c.type('input[type=tel]', '9000088099'); await c.click('Save tenant');
    await must(c, `document.body.innerText.includes('already exists')`, 'the server error did not show');
  });

  const freeBed = async (c, room, label) => {
    const st = (await c.api('GET', `/properties/${c.ids.hostel}/structure`)).body;
    const r = st.buildings.flatMap((b) => b.floors.flatMap((f) => f.rooms)).find((x) => x.name === room);
    return r.beds.find((b) => b.label === label).public_id;
  };
  add('t2:assign:empty-form', { property: 'hostel', forms: true }, async (c) => { await c.open('/tenancies/new', { property: 'hostel' }); await must(c, `document.body.innerText.includes('First bill')`, 'the assign form did not show'); });
  add('t2:assign:bed-preview', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/tenants', { property: 'hostel' }); const bed = await freeBed(c, 'Dorm Hall With Twenty Beds', '18'); const t = await firstTenant(c, 'Dorm Tenant 5');
    await c.open(`/tenancies/new?bed=${bed}&tenant=${t.public_id}`, { property: 'hostel' });
    const mid = new Date(); mid.setUTCDate(20); await c.fill('Move in date', mid.toISOString().slice(0, 10));
    await must(c, `document.body.innerText.includes('Total for the first month')`, 'the first bill preview did not show');
  });
  add('t2:assign:flat-people-extras', { property: 'apartments', forms: true }, async (c) => {
    await c.open('/rooms', { property: 'apartments' });
    const st = (await c.api('GET', `/properties/${c.ids.apartments}/structure`)).body;
    const flat = st.buildings.flatMap((b) => b.floors.flatMap((f) => f.rooms)).find((x) => x.name.startsWith('Flat 302'));
    await c.open(`/tenancies/new?room=${flat.public_id}`, { property: 'apartments' });
    await c.click('Add a person'); await c.click('Add an extra'); await c.sleep(200);
    await must(c, `document.body.innerText.includes('People living here') && document.body.innerText.includes('Monthly extras')`, 'people and extras cards did not show');
  });
  add('t2:assign:errors', { property: 'hostel' }, async (c) => { await c.open('/tenancies/new', { property: 'hostel' }); await c.click('Assign the unit'); await must(c, `document.body.innerText.includes('Pick the tenant') && document.body.innerText.includes('Pick the unit')`, 'the errors did not show'); });
  add('t2:assign:all-view', { property: 'all' }, async (c) => { await c.open('/tenancies/new', { property: 'all' }); await must(c, `document.body.innerText.includes('Pick a property')`, 'the property chooser did not show'); });

  add('t2:pay', { property: 'hostel', forms: true }, async (c) => { await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenancies/${x.tenancy.public_id}/pay`, { property: 'hostel' }); await must(c, `document.body.innerText.includes('Where the money goes')`, 'the payment form did not show'); });
  add('t2:pay:partial-plan', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenancies/${x.tenancy.public_id}/pay`, { property: 'hostel' });
    await c.fill('Amount received', '1234.50'); await must(c, `document.body.innerText.includes('Part payment')`, 'the plan did not show');
  });
  add('t2:pay:advance-plan', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenancies/${x.tenancy.public_id}/pay`, { property: 'hostel' });
    await c.fill('Amount received', '9999999'); await must(c, `document.body.innerText.includes('Advance credit')`, 'the advance line did not show');
  });
  add('t2:pay:large-confirm', { property: 'hostel' }, async (c) => {
    c.mock('POST', /\/tenancies\/[^/]+\/payments$/, 400, { error: 'amount looks too high' });
    await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenancies/${x.tenancy.public_id}/pay`, { property: 'hostel' });
    await c.fill('Amount received', '99999999'); await c.clickSel('form button[type=submit]');
    await must(c, `document.body.innerText.includes('Yes, record it') && document.body.innerText.includes('right?')`, 'the confirm step did not show');
  });
  add('t2:pay:error', { property: 'hostel' }, async (c) => {
    c.mock('POST', /\/tenancies\/[^/]+\/payments$/, 409, { error: 'this tenancy has ended' });
    await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenancies/${x.tenancy.public_id}/pay`, { property: 'hostel' });
    await c.fill('Amount received', '100'); await c.clickSel('form button[type=submit]'); await must(c, `document.body.innerText.includes('has ended')`, 'the error did not show');
  });
  add('t2:receipt', { zoom: true }, async (c) => { await c.open('/tenants'); const p = await firstPayment(c, 'kind=rent&'); await c.open(`/payments/${p.public_id}`); await must(c, `document.body.innerText.includes('Receipt number') && document.body.innerText.includes('Share on WhatsApp')`, 'the receipt did not show'); });
  add('t2:receipt:gst', {}, async (c) => { await c.open('/tenants'); const x = await tenancyOf(c, 'Shop Tenant'); const r = await c.api('GET', `/payments?tenancy_id=${x.tenancy.public_id}&kind=rent&limit=1`); await c.open(`/payments/${r.body.payments[0].public_id}`); await must(c, `document.body.innerText.includes('GSTIN') && document.body.innerText.includes('GST')`, 'the GST receipt did not show'); });
  add('t2:receipt:reverse-form', {}, async (c) => { await c.open('/tenants'); const p = await firstPayment(c, 'kind=rent&'); await c.open(`/payments/${p.public_id}`); await c.click('Reverse this payment'); await must(c, `document.body.innerText.includes('Reason (required)')`, 'the reverse form did not show'); });
  add('t2:receipt:staff', {}, async (c) => { await c.open('/tenants'); const p = await firstPayment(c, 'kind=rent&'); c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); await c.open(`/payments/${p.public_id}`); await must(c, `document.body.innerText.includes('Receipt number') && !document.body.innerText.includes('Reverse this payment')`, 'staff can see the reverse action'); });

  add('t2:end:step1', { property: 'hostel', forms: true }, async (c) => { await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenancies/${x.tenancy.public_id}/end`, { property: 'hostel' }); await must(c, `document.body.innerText.includes('Step 1 of 2')`, 'step 1 did not show'); });
  add('t2:end:step2', { property: 'hostel', forms: true }, async (c) => { await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenancies/${x.tenancy.public_id}/end`, { property: 'hostel' }); await c.click('Show the final bill'); await must(c, `document.body.innerText.includes('Step 2 of 2')`, 'step 2 did not show'); });
  add('t2:end:deposit', { property: 'commercial', forms: true }, async (c) => {
    await c.open('/tenants', { property: 'commercial' }); const x = await tenancyOf(c, 'Shop Tenant'); await c.open(`/tenancies/${x.tenancy.public_id}/end`, { property: 'commercial' });
    await c.click('Show the final bill'); await must(c, `document.body.innerText.includes('Deposit held')`, 'the deposit step did not show');
    await c.click('Add a deduction'); await c.fill('Deduction for', 'Wall paint and a broken shutter lock repair'); await c.fill('Amount kept', '25000');
    await must(c, `document.body.innerText.includes('Held') && document.body.innerText.includes('refund')`, 'the live numbers did not show');
  });
  add('t2:end:staff', {}, async (c) => { await c.open('/tenants'); const x = await tenancyOf(c, 'Dorm Tenant 5'); c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); await c.open(`/tenancies/${x.tenancy.public_id}/end`); await must(c, `document.body.innerText.includes('Owner only')`, 'staff reached the end screen'); });
  add('t2:rent-change', { property: 'hostel', forms: true }, async (c) => { await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenancies/${x.tenancy.public_id}/rent`, { property: 'hostel' }); await must(c, `document.body.innerText.includes('New rent per month')`, 'the form did not show'); });

  add('t2:rent', { zoom: true }, async (c) => { await c.open('/rent'); await must(c, `document.body.innerText.includes('Rent collection')`, 'rent did not show'); });
  add('t2:rent:property', { property: 'hostel' }, async (c) => { await c.open('/rent', { property: 'hostel' }); });
  add('t2:rent:overdue-filter', {}, async (c) => { await c.open('/rent'); await c.click('Overdue'); });
  add('t2:rent:due-filter', {}, async (c) => { await c.open('/rent'); await c.click('Due'); });
  add('t2:rent:empty', {}, async (c) => { c.mock('GET', /^\/dues/, 200, { property_id: 'all', today: '2026-01-01', overdue_paise: 0, pending_paise: 0, overdue_tenancies: 0, pending_tenancies: 0, dues: [], truncated: false }); await c.open('/rent'); await must(c, `document.body.innerText.includes('Nothing is due')`, 'the empty state did not show'); });
  add('t2:rent:staff', {}, async (c) => { c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); await c.open('/rent'); await c.sleep(300); });
  add('t2:dashboard:all', { property: 'all' }, async (c) => { await c.open('/home', { property: 'all' }); await must(c, `document.body.innerText.includes('Collected in') && !document.body.innerText.includes('Sample data')`, 'the dashboard shows sample data'); });
  add('t2:dashboard:staff', {}, async (c) => { c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); await c.open('/home', { property: 'all' }); await must(c, `!document.body.innerText.includes('Recent activity')`, 'staff see the activity card'); });
  add('t2:activity', {}, async (c) => { await c.open('/activity'); await must(c, `document.body.innerText.includes('Activity log')`, 'activity did not show'); });
  add('t2:activity:payments', {}, async (c) => { await c.open('/activity'); await c.click('Payments'); await c.sleep(400); });
  add('t2:activity:property', { property: 'hostel' }, async (c) => { await c.open('/activity', { property: 'hostel' }); });
  add('t2:activity:staff', {}, async (c) => { c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); await c.open('/activity'); await must(c, `document.body.innerText.includes('Owner only')`, 'staff see the activity log'); });
  add('t2:rooms:tenants', { property: 'hostel' }, async (c) => { await c.open('/rooms', { property: 'hostel' }); await c.sleep(300); });
  add('t2:rooms:flats', { property: 'apartments' }, async (c) => { await c.open('/rooms', { property: 'apartments' }); await must(c, `document.body.innerText.includes('Occupied,')`, 'the flat tenant name did not show'); });

  // Flows that really create data (opt in with --flows). Everything they make carries the name "T2 Walk" and is removed again by the
  // backend script backend/dev/cleanup_walk.js, because the app itself can never delete tenancy history.
  if (withFlows) {
    const clean = () => { try { execFileSync(process.execPath, [join(ROOT, '..', 'backend', 'dev', 'cleanup_walk.js')], { cwd: join(ROOT, '..', 'backend'), stdio: 'ignore' }); } catch { /* reported by the next state */ } };
    const flow = (id, opts, fn) => add(id, opts, async (c) => { clean(); try { await fn(c); } finally { clean(); } });
    const mkTenant = async (c, name, phone) => { const r = await c.api('POST', '/tenants', { name, phone }); if (r.status !== 201) throw new Error(`could not create a tenant: ${JSON.stringify(r.body)}`); return r.body.tenant; };
    const phone = () => `90000${String(80000 + Math.floor(Math.random() * 9999))}`;
    const pathIs = (re) => `${re}.test(location.pathname)`;

    flow('flow:t2:add-tenant', { property: 'hostel' }, async (c) => {
      await c.open('/tenants/new', { property: 'hostel' });
      await c.fill('Full name', 'T2 Walk Added'); await c.type('input[type=tel]', phone()); await c.fill('Email', 'walk@example.com');
      await c.click('Save tenant');
      await must(c, `${pathIs('/\\/tenants\\/[0-9a-f-]{36}$/')} && document.body.innerText.includes('T2 Walk Added')`, 'saving a tenant did not open the tenant page');
    });
    // OCR1: a sample screenshot is uploaded on the real pay screen with a stubbed Node answer. The form is prefilled and badged, and nothing is recorded.
    flow('flow:ocr1:pay-prefill', { property: 'hostel' }, async (c) => {
      c.mock('POST', /\/ocr\/scan-payment$/, 200, { ocr_available: true, utr_number: '432198765012', amount_paise: 5000, status_detected: 'success', confidence: { overall: 0.9 }, duplicate: false, amount_match: 'mismatch', expected_amount_paise: 900000 });
      await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5');
      await c.open(`/tenancies/${x.tenancy.public_id}/pay`, { property: 'hostel' });
      const before = (await c.api('GET', `/tenancies/${x.tenancy.public_id}`)).body.tenancy.payments;
      await uploadTo(c, 'scan-payment-input');
      await must(c, `document.body.innerText.includes('Amount differs from what is due') && ${inputHas('50')} && ${inputHas('432198765012')}`, 'the stubbed scan did not prefill the form with the badge');
      await must(c, `/\\/pay$/.test(location.pathname)`, 'a scan must not submit the payment');
      const after = (await c.api('GET', `/tenancies/${x.tenancy.public_id}`)).body.tenancy.payments;
      if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('a scan recorded a payment');
    });
    flow('flow:t2:assign-bed', { property: 'hostel' }, async (c) => {
      await c.open('/tenants', { property: 'hostel' });
      const t = await mkTenant(c, 'T2 Walk Bed', phone()); const bed = await freeBed(c, 'Dorm Hall With Twenty Beds', '17');
      await c.open(`/tenancies/new?tenant=${t.public_id}&bed=${bed}`, { property: 'hostel' });
      await must(c, `document.body.innerText.includes('Total for the first month')`, 'the first bill preview is missing');
      await c.fill('Deposit expected', '5000'); await c.fill('Rent is due on day', '1'); await c.click('Assign the unit');
      await must(c, `${pathIs('/\\/tenants\\/[0-9a-f-]{36}$/')} && document.body.innerText.includes('Dorm Hall With Twenty Beds / 17')`, 'assigning a bed did not open the tenant with the bed');
      const r = await c.api('GET', `/tenancies?tenant_id=${t.public_id}`); if (!r.body.tenancies[0] || r.body.tenancies[0].unit.bed.label !== '17') throw new Error('the tenancy is not on bed 17');
    });
    flow('flow:t2:assign-flat-occupant', { property: 'apartments' }, async (c) => {
      await c.open('/tenants', { property: 'apartments' });
      const t = await mkTenant(c, 'T2 Walk Flat', phone());
      const st = (await c.api('GET', `/properties/${c.ids.apartments}/structure`)).body;
      const flat = st.buildings.flatMap((b) => b.floors.flatMap((f) => f.rooms)).find((x) => x.name.startsWith('Flat 302'));
      await c.open(`/tenancies/new?tenant=${t.public_id}&room=${flat.public_id}`, { property: 'apartments' });
      await c.click('Add a person'); await c.type('input[aria-label="Person 1"]', 'T2 Walk Spouse');
      await c.fill('Rent is due on day', '1'); await c.click('Assign the unit');
      await must(c, `${pathIs('/\\/tenants\\/[0-9a-f-]{36}$/')} && document.body.innerText.includes('T2 Walk Spouse')`, 'the flat tenancy with an occupant did not open the tenant with the occupant');
    });
    flow('flow:t2:payment-and-reverse', { property: 'hostel' }, async (c) => {
      await c.open('/tenants', { property: 'hostel' });
      const t = await mkTenant(c, 'T2 Walk Pay', phone()); const bed = await freeBed(c, 'Dorm Hall With Twenty Beds', '18');
      const made = await c.api('POST', '/tenancies', { due_day: 1, tenant_id: t.public_id, bed_id: bed, start_date: new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10) });
      if (made.status !== 201) throw new Error(`could not create the tenancy: ${JSON.stringify(made.body)}`);
      const id = made.body.tenancy.public_id;
      await c.open(`/tenancies/${id}/pay`, { property: 'hostel' });
      await c.fill('Amount received', '1000'); await c.fill('UPI or bank reference', 'WALK-UTR-1'); await c.clickSel('form button[type=submit]');
      await must(c, `${pathIs('/\\/payments\\/[0-9a-f-]{36}$/')} && document.body.innerText.includes('Receipt number')`, 'recording a partial payment did not open the receipt');
      await c.click('Reverse this payment'); await c.fill('Reason (required)', 'T2 Walk reversal'); await c.click('Reverse payment');
      await must(c, `document.body.innerText.includes('Reversed on')`, 'reversing the payment did not mark the receipt reversed');
      const r = await c.api('GET', `/tenancies/${id}`); if (r.body.tenancy.ledger.credit_paise !== 0 || r.body.tenancy.ledger.charges.some((x) => x.paid_paise > 0)) throw new Error('the reversed payment still pays a bill');
    });
    flow('flow:t2:end-tenancy', { property: 'hostel' }, async (c) => {
      await c.open('/tenants', { property: 'hostel' });
      const t = await mkTenant(c, 'T2 Walk End', phone()); const bed = await freeBed(c, 'Dorm Hall With Twenty Beds', '19');
      const made = await c.api('POST', '/tenancies', { due_day: 1, tenant_id: t.public_id, bed_id: bed, start_date: new Date().toISOString().slice(0, 8) + '01' });
      if (made.status !== 201) throw new Error(`could not create the tenancy: ${JSON.stringify(made.body)}`);
      const id = made.body.tenancy.public_id;
      await c.open(`/tenancies/${id}/end`, { property: 'hostel' });
      await c.click('Show the final bill'); await must(c, `document.body.innerText.includes('Step 2 of 2')`, 'the final bill did not show');
      await c.click('End the tenancy');
      await must(c, `${pathIs('/\\/tenants\\/[0-9a-f-]{36}$/')} && document.body.innerText.includes('Moved out')`, 'ending the tenancy did not open the tenant as moved out');
      const bedNow = (await c.api('GET', `/properties/${c.ids.hostel}/structure`)).body.buildings.flatMap((b) => b.floors.flatMap((f) => f.rooms)).find((x) => x.name === 'Dorm Hall With Twenty Beds').beds.find((b) => b.label === '19');
      if (bedNow.status !== 'vacant') throw new Error('the bed is not free after the move out');
    });
  }


  // ---- Brick P1: payment link, the public pay page, payments to verify ------------------------------------------------
  const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCdE'.slice(0, 43);
  const PAY_PAGE = {
    property_name: PROPS.hostel, unit_label: 'Bed', unit: 'Dorm Hall With Twenty Beds / 17', tenant_first_name: 'Venkatasatyanarayana',
    payee_name: 'Sri Venkateswara Sai Residency Boys Hostel', upi_uri: 'upi://pay?pa=sri.venkateswara.sai.residency.boys.hostel@okaxis&pn=Sri%20Venkateswara&am=27000.00&cu=INR&tn=Rent%20Nov%202026',
    outstanding_paise: 2700000, amount_paise: 2700000, amount_is_custom: false, upi_vpa: 'sri.venkateswara.sai.residency.boys.hostel@okaxis', overdue_paise: 1800000, next_due_date: '2026-10-01', has_pending_submission: false, max_amount_paise: 10800000,
  };
  const PAY_SENT = { received: true, status: 'pending_verification', amount_paise: 2700000, utr_number: '********8901' };
  const uuidN = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const SUB = (n, o = {}) => ({
    public_id: uuidN(700 + n), status: 'pending_verification', channel: 'web_link', utr_number: String(412345678900 + n), amount_paise: 1250000 + n * 100, has_screenshot: false,
    submitted_at: '2026-11-23T09:30:00.000Z', decided_at: null, decided_via: null, reject_reason: null,
    tenant: { public_id: uuidN(800 + n), name: n % 2 ? 'శ్రీ వేంకటేశ్వర సత్యనారాయణ మూర్తి చిట్టిబాబు' : 'Venkatasatyanarayana Subrahmanyeswara Prasad Chittibabu' },
    tenancy: { public_id: uuidN(900 + n), rent_paise: 900000, status: 'active', outstanding_paise: 2700000 },
    property: { public_id: uuidN(1000), name: PROPS.hostel }, unit_label: 'Dorm Hall With Twenty Beds / 17', payment: null, ...o,
  });
  const payOpen = (c, page = PAY_PAGE, status = 200) => { c.mock('GET', /^\/public\/pay\/[^/]+$/, status, page); return c.open(`/pay/${TOKEN}`, { auth: false }); };
  const payFill = async (c, utr = '412345678901', amount = '27000') => { await c.fill('Amount you paid', amount); await c.type('#pay-utr', utr); };
  const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const walkDir = mkdtempSync(join(tmpdir(), 'p1-walk-'));
  const pngFile = join(walkDir, 'payment-screenshot.png');
  writeFileSync(pngFile, Buffer.from(PNG_B64, 'base64'));
  const verifyLists = (c, pending, count = pending.length) => {
    c.mock('GET', /^\/payment-submissions\/count/, 200, { count });
    c.mock('GET', /^\/payment-submissions(\?|$)/, 200, { submissions: pending, next_cursor: null });
  };

  add('p1:pay:page', { auth: false, skipBottom: true, zoom: true }, async (c) => {
    await payOpen(c);
    await must(c, `!!document.querySelector('canvas.pay-qr') && document.body.innerText.includes('Try opening my UPI app') && document.body.innerText.includes('Copy UPI ID') && document.body.innerText.includes('Copy amount') && document.body.innerText.includes('I have paid')`, 'the pay page lacks the QR, the buttons or the form');
    await must(c, `document.querySelector('a.btn[href^="upi:"]').getAttribute('href').startsWith('upi://pay?')`, 'the UPI app button does not carry the upi link');
    await must(c, `!!document.querySelector('meta[name=robots][content*=noindex]') && !!document.querySelector('meta[name=referrer][content=no-referrer]')`, 'the pay page lacks noindex or no-referrer');
    await must(c, `document.querySelector('#pay-utr').inputMode === 'numeric'`, 'the UTR field has no numeric keyboard');
  });
  add('p1:pay:long-names', { auth: false, skipBottom: true }, async (c) => {
    await payOpen(c, { ...PAY_PAGE, tenant_first_name: 'Venkatasatyanarayanasubrahmanyeswaraprasadchittibabu', unit: 'Pneumonoultramicroscopicsilicovolcanoconiosis Wing / Bed 17', payee_name: PROPS.longword });
    await must(c, `document.body.innerText.includes('Hello')`, 'the long names page did not show');
  });
  add('p1:pay:form-errors', { auth: false, skipBottom: true, forms: true }, async (c) => {
    await payOpen(c); await c.fill('Amount you paid', ''); await c.type('#pay-utr', '12ab'); await c.click('Send to my owner');
    await must(c, `document.body.innerText.includes('exactly 12 digits') && document.body.innerText.includes('Enter the amount')`, 'the form errors did not show');
    await must(c, `document.querySelector('#pay-utr').value === '12'`, 'letters were accepted in the UTR');
  });
  add('p1:pay:screenshot-preview', { auth: false, skipBottom: true, forms: true }, async (c) => {
    await payOpen(c); await c.upload('input.pay-file', pngFile);
    await must(c, `!!document.querySelector('.pay-shot img') && document.body.innerText.includes('Remove picture')`, 'the screenshot preview did not show');
  });
  add('p1:pay:sent', { auth: false, skipBottom: true }, async (c) => {
    c.mock('POST', /\/public\/pay\/[^/]+\/submissions$/, 201, PAY_SENT);
    await payOpen(c); await payFill(c); await c.click('Send to my owner');
    await must(c, `document.body.innerText.includes('Sent to your owner') && document.body.innerText.includes('they will confirm') || document.body.innerText.includes('will confirm it')`, 'the success message did not show');
  });
  add('p1:pay:duplicate-utr', { auth: false, skipBottom: true }, async (c) => {
    c.mock('POST', /\/public\/pay\/[^/]+\/submissions$/, 409, { error: 'utr already used' });
    await payOpen(c); await payFill(c); await c.click('Send to my owner');
    await must(c, `document.body.innerText.includes('already sent')`, 'the duplicate UTR error did not show');
  });
  add('p1:pay:rate-limited', { auth: false, skipBottom: true }, async (c) => {
    c.mock('POST', /\/public\/pay\/[^/]+\/submissions$/, 429, { error: 'too many requests, please try again later' });
    await payOpen(c); await payFill(c); await c.click('Send to my owner');
    await must(c, `document.body.innerText.includes('Too many tries')`, 'the rate limit error did not show');
  });
  add('p1:pay:waiting', { auth: false, skipBottom: true }, async (c) => { await payOpen(c, { ...PAY_PAGE, has_pending_submission: true }); await must(c, `document.body.innerText.includes('Waiting for your owner')`, 'the waiting state did not show'); });
  add('p1:pay:no-upi', { auth: false, skipBottom: true }, async (c) => { await payOpen(c, { ...PAY_PAGE, upi_uri: null, payee_name: null }); await must(c, `document.body.innerText.includes('has not set up UPI')`, 'the no UPI state did not show'); });
  add('p1:pay:nothing-due', { auth: false, skipBottom: true }, async (c) => { await payOpen(c, { ...PAY_PAGE, outstanding_paise: 0, amount_paise: 0, overdue_paise: 0, next_due_date: null, upi_uri: PAY_PAGE.upi_uri.replace('&am=27000.00', '') }); await must(c, `document.body.innerText.includes('Nothing is due')`, 'the nothing due state did not show'); });
  add('p1:pay:dead-link', { auth: false, skipBottom: true }, async (c) => { await payOpen(c, { error: 'not found' }, 404); await must(c, `document.body.innerText.includes('not working')`, 'the dead link state did not show'); });

  add('p1:verify:list', { zoom: true }, async (c) => {
    verifyLists(c, [SUB(1), SUB(2, { amount_paise: 99999999 }), SUB(3)]);
    await c.open('/verify'); await must(c, `document.body.innerText.includes('Payments to verify') && document.body.innerText.includes('Check this UTR in your bank or UPI app before you approve. A screenshot is not proof of money.')`, 'the verify list or the warning did not show');
  });
  add('p1:verify:list-property', { property: 'hostel' }, async (c) => { verifyLists(c, [SUB(1)]); await c.open('/verify', { property: 'hostel' }); await must(c, `document.body.innerText.includes('Approve')`, 'the verify list did not show'); });
  add('p1:verify:approve-form', { forms: true }, async (c) => {
    verifyLists(c, [SUB(1)]); await c.open('/verify'); await c.click('Approve');
    await must(c, `document.body.innerText.includes('Amount to record') && document.body.innerText.includes('Approve and record')`, 'the approve form did not show');
  });
  add('p1:verify:large-confirm', { forms: true }, async (c) => {
    verifyLists(c, [SUB(1)]); c.mock('POST', /\/payment-submissions\/[^/]+\/approve$/, 400, { error: 'amount looks too high' });
    await c.open('/verify'); await c.click('Approve'); await c.fill('Amount to record', '999999'); await c.click('Approve and record');
    await must(c, `document.body.innerText.includes('more than 12 months of rent') && document.body.innerText.includes('Yes, approve')`, 'the large amount confirm step did not show');
  });
  add('p1:verify:reject-form', { forms: true }, async (c) => {
    verifyLists(c, [SUB(1)]); await c.open('/verify'); await c.click('Reject');
    await c.click('Reject'); await must(c, `document.body.innerText.includes('Why are you rejecting it')`, 'the reject form did not show');
  });
  add('p1:verify:reject-error', { forms: true }, async (c) => {
    verifyLists(c, [SUB(1)]); c.mock('POST', /\/payment-submissions\/[^/]+\/reject$/, 409, { error: 'this payment has already been decided' });
    await c.open('/verify'); await c.click('Reject'); await c.fill('Why are you rejecting it', 'not received in my bank'); await c.clickSel('form.decide button[type=submit]');
    await must(c, `document.body.innerText.includes('already been decided')`, 'the 409 did not show');
  });
  add('p1:verify:rejected-tab', {}, async (c) => {
    c.mock('GET', /^\/payment-submissions\/count/, 200, { count: 2 });
    // mocks match the path only, not the query, so the one list answers every tab
    c.mock('GET', /^\/payment-submissions$/, 200, { submissions: [SUB(4, { status: 'rejected', reject_reason: 'Not received in my bank account, please check the number and send it again', decided_at: '2026-11-23T10:00:00.000Z' })], next_cursor: null });
    await c.open('/verify'); await c.click('Rejected'); await must(c, `document.body.innerText.includes('Not received in my bank')`, 'the rejected list did not show');
  });
  add('p1:verify:approved-tab', {}, async (c) => {
    c.mock('GET', /^\/payment-submissions\/count/, 200, { count: 0 });
    c.mock('GET', /^\/payment-submissions$/, 200, { submissions: [SUB(5, { status: 'verified', payment: { public_id: uuidN(555), receipt_no: 123456 }, decided_at: '2026-11-23T10:00:00.000Z' })], next_cursor: null });
    await c.open('/verify'); await c.click('Approved'); await must(c, `document.body.innerText.includes('Receipt 123456')`, 'the approved list did not show');
  });
  add('p1:verify:empty', {}, async (c) => { verifyLists(c, [], 0); await c.open('/verify'); await must(c, `document.body.innerText.includes('Nothing to verify')`, 'the empty state did not show'); });
  add('p1:verify:error', { skipBottom: true }, async (c) => { c.mock('GET', /^\/payment-submissions(\?|$)/, 500, { error: 'internal error' }); c.mock('GET', /^\/payment-submissions\/count/, 200, { count: 0 }); await c.open('/verify'); await must(c, `document.body.innerText.includes('Try again') || document.body.innerText.includes('Retry')`, 'the error state did not show'); });
  add('p1:verify:staff', {}, async (c) => { c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); verifyLists(c, [SUB(1)]); await c.open('/verify'); await must(c, `document.body.innerText.includes('Approve') && document.body.innerText.includes('Reject')`, 'staff cannot see the verify list'); });
  add('p1:nav:badge', { property: 'all' }, async (c) => {
    c.mock('GET', /^\/payment-submissions\/count/, 200, { count: 128 });
    await c.open('/home', { property: 'all' }); await must(c, `!!document.querySelector('.count-badge, .count-dot')`, 'the count badge did not show');
    await must(c, `document.body.innerText.includes('Payments to verify')`, 'the dashboard tile did not show');
  });
  add('p1:nav:more-sheet', { only: (vp) => vp.w < 768, skipBottom: true }, async (c) => {
    c.mock('GET', /^\/payment-submissions\/count/, 200, { count: 7 });
    await c.open('/home', { property: 'mixed' }); await c.click('More'); await c.sleep(300);
    await must(c, `document.body.innerText.includes('Payments to verify') && !!document.querySelector('.count-badge.inline')`, 'the More sheet lacks Payments to verify with its count');
  });

  const PAYLINK_ACTIVE = { pay_link: { public_id: uuidN(77), created_at: '2026-11-01T00:00:00.000Z', expires_at: '2027-01-30T00:00:00.000Z', last_used_at: '2026-11-20T00:00:00.000Z', expired: false } };
  const NEW_URL = `https://example-owner-site.in/owner/pay/${TOKEN}`;
  add('p1:tenant:paylink-none', {}, async (c) => {
    c.mock('GET', /\/tenancies\/[^/]+\/pay-links$/, 200, { pay_link: null });
    await c.open('/tenants'); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenants/${x.tenant.public_id}`);
    await must(c, `document.body.innerText.includes('Payment link') && document.body.innerText.includes('One link works for every month') && document.body.innerText.includes('Make payment link')`, 'the payment link card did not show');
  });
  add('p1:tenant:paylink-active', {}, async (c) => {
    c.mock('GET', /\/tenancies\/[^/]+\/pay-links$/, 200, PAYLINK_ACTIVE);
    await c.open('/tenants'); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenants/${x.tenant.public_id}`);
    await must(c, `document.body.innerText.includes('A link is active')`, 'the active link text did not show');
    await c.click('Make a new link'); await must(c, `document.body.innerText.includes('The old link will stop working')`, 'the replace warning did not show');
  });
  add('p1:tenant:paylink-made', {}, async (c) => {
    c.mock('GET', /\/tenancies\/[^/]+\/pay-links$/, 200, { pay_link: null });
    c.mock('POST', /\/tenancies\/[^/]+\/pay-links$/, 201, { pay_link: { ...PAYLINK_ACTIVE.pay_link, url: NEW_URL } });
    await c.open('/tenants'); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenants/${x.tenant.public_id}`);
    await c.click('Make payment link');
    await must(c, `document.body.innerText.includes('Share on WhatsApp') && document.body.innerText.includes('only time the full link is shown')`, 'the new link did not show with Share on WhatsApp');
    await must(c, `[...document.querySelectorAll('a')].some((a) => a.textContent.includes('Share on WhatsApp') && a.href.startsWith('https://wa.me/') && a.href.includes(encodeURIComponent('/pay/')))`, 'the WhatsApp share link lacks the pay link');
  });
  add('p1:tenant:paylink-staff', {}, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); c.mock('GET', /\/tenancies\/[^/]+\/pay-links$/, 200, PAYLINK_ACTIVE);
    await c.open('/tenants'); const x = await tenancyOf(c, 'Dorm Tenant 5'); await c.open(`/tenants/${x.tenant.public_id}`);
    await must(c, `document.body.innerText.includes('Payment link') && document.body.innerText.includes('Revoke')`, 'staff cannot reach the payment link card');
  });

  // Flows that really create data (opt in with --flows). Tenants are named "T2 Walk P1 ..." so backend/dev/cleanup_walk.js removes them,
  // with their pay links, claims and screenshot files. The hostel UPI id is set for the walk and put back afterwards.
  if (withFlows) {
    const clean = () => { try { execFileSync(process.execPath, [join(ROOT, '..', 'backend', 'dev', 'cleanup_walk.js')], { cwd: join(ROOT, '..', 'backend'), stdio: 'ignore' }); } catch { /* reported by the next state */ } };
    const phone = () => `90000${String(10000 + Math.floor(Math.random() * 9999))}`;
    const newUtr = () => String(500000000000 + Math.floor(Math.random() * 99999999999));
    const pathIs = (re) => `${re}.test(location.pathname)`;
    const ago = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const walkUpi = () => { try { execFileSync(process.execPath, [join(ROOT, '..', 'backend', 'dev', 'cleanup_walk.js'), 'upi-on'], { cwd: join(ROOT, '..', 'backend'), stdio: 'ignore' }); } catch { /* reported by the next state */ } };
    const flow = (id, opts, fn) => add(id, { property: 'hostel', ...opts }, async (c) => {
      clean(); walkUpi();
      try { await c.open('/tenants', { property: 'hostel' }); await fn(c); } finally { clean(); }
    });
    const lease = async (c, label) => {
      const r = await c.api('POST', '/tenants', { name: `T2 Walk P1 bed ${label}`, phone: phone() });
      if (r.status !== 201) throw new Error(`could not create a tenant: ${JSON.stringify(r.body)}`);
      const bed = await freeBed(c, 'Dorm Hall With Twenty Beds', label);
      const made = await c.api('POST', '/tenancies', { due_day: 1, tenant_id: r.body.tenant.public_id, bed_id: bed, start_date: ago(40) });
      if (made.status !== 201) throw new Error(`could not create the tenancy: ${JSON.stringify(made.body)}`);
      return { tenant: r.body.tenant, id: made.body.tenancy.public_id };
    };
    const link = async (c, id) => { const r = await c.api('POST', `/tenancies/${id}/pay-links`, {}); if (r.status !== 201) throw new Error(`no pay link: ${JSON.stringify(r.body)}`); return r.body.pay_link.url.split('/pay/')[1]; };
    // A claim from the tenant's side, made by a plain request (the page itself is walked in flow:p1:public-submit).
    const claim = (c, token, utr, paise, shot) => c.ev(`(async () => {
      const f = new FormData(); f.append('utr', ${JSON.stringify(utr)}); f.append('amount_paise', ${JSON.stringify(String(paise))});
      ${shot ? `const blob = await (await fetch('data:image/png;base64,${PNG_B64}')).blob(); f.append('screenshot', blob, 'p.png');` : ''}
      const r = await fetch('/api/v1/public/pay/${token}/submissions', { method: 'POST', body: f }); let b = null; try { b = await r.json(); } catch (e) { b = null; } return { status: r.status, body: b }; })()`);

    flow('flow:p1:create-link', {}, async (c) => {
      const l = await lease(c, '17');
      await c.open(`/tenants/${l.tenant.public_id}`, { property: 'hostel' });
      await must(c, `document.body.innerText.includes('Make payment link')`, 'the payment link card did not show');
      await c.click('Make payment link');
      await must(c, `!!document.querySelector('#pay-link-url') && /\\/pay\\/[A-Za-z0-9_-]{43}$/.test(document.querySelector('#pay-link-url').value)`, 'the new link did not show');
      await must(c, `[...document.querySelectorAll('a')].some((a) => a.textContent.includes('Share on WhatsApp') && a.href.startsWith('https://wa.me/'))`, 'Share on WhatsApp is missing');
      const first = await c.ev(`document.querySelector('#pay-link-url').value`);
      await c.click('Make a new link'); await must(c, `document.body.innerText.includes('The old link will stop working')`, 'no warning before a replacement');
      await c.click('Make new link'); await must(c, `document.querySelector('#pay-link-url') && document.querySelector('#pay-link-url').value !== ${JSON.stringify(first)}`, 'replacing did not give a new link');
      const oldToken = first.split('/pay/')[1];
      const dead = await c.ev(`fetch('/api/v1/public/pay/${oldToken}').then((r) => r.status)`);
      if (dead !== 404) throw new Error(`the replaced link still answers ${dead}`);
      await c.click('Revoke'); await c.click('Revoke link');
      await must(c, `document.body.innerText.includes('No link yet')`, 'revoking did not clear the link');
    });
    flow('flow:p1:public-submit', {}, async (c) => {
      const l = await lease(c, '17');
      const token = await link(c, l.id);
      await c.open(`/pay/${token}`, { auth: false });
      await must(c, `!!document.querySelector('canvas.pay-qr') && document.body.innerText.includes('Hello T2')`, 'the pay page did not draw');
      const noToken = await c.ev(`localStorage.getItem('crawlup_token')`);
      if (noToken) throw new Error('the pay page opened with a login token in storage');
      // without a screenshot
      const utr1 = newUtr();
      await payFill(c, utr1, '1000'); await c.click('Send to my owner');
      await must(c, `document.body.innerText.includes('Sent to your owner')`, 'sending without a screenshot did not work');
      // with a screenshot
      await c.click('Send another payment'); await must(c, `!!document.querySelector('#pay-utr')`, 'the form did not come back');
      const utr2 = newUtr();
      await payFill(c, utr2, '500'); await c.upload('input.pay-file', pngFile);
      await must(c, `!!document.querySelector('.pay-shot img')`, 'the preview did not show');
      await c.click('Send to my owner'); await must(c, `document.body.innerText.includes('Sent to your owner')`, 'sending with a screenshot did not work');
      // the same UTR again is refused in words
      await c.click('Send another payment'); await payFill(c, utr1, '1000'); await c.click('Send to my owner');
      await must(c, `document.body.innerText.includes('already sent')`, 'the duplicate UTR was not refused');
      await c.open('/tenants', { property: 'hostel' });
      const list = await c.api('GET', `/payment-submissions?property_id=${c.ids.hostel}&limit=100`);
      const mine = list.body.submissions.filter((x) => [utr1, utr2].includes(x.utr_number));
      if (mine.length !== 2 || mine.filter((x) => x.has_screenshot).length !== 1) throw new Error('the two claims are not stored as sent');
    });
    flow('flow:p1:approve', {}, async (c) => {
      const l = await lease(c, '17');
      const token = await link(c, l.id);
      const utr = newUtr();
      const sent = await claim(c, token, utr, 1000000, true);
      if (sent.status !== 201) throw new Error(`claim refused: ${JSON.stringify(sent.body)}`);
      await c.open('/verify', { property: 'hostel' });
      await must(c, `document.body.innerText.includes(${JSON.stringify(utr)}) && document.body.innerText.includes('A screenshot is not proof of money.')`, 'the claim did not show in Payments to verify');
      await must(c, `!!document.querySelector('.shot-thumb img')`, 'the screenshot thumbnail did not load');
      await c.clickSel('.shot-thumb'); await must(c, `!!document.querySelector('.shot-dialog img')`, 'the larger screenshot did not open'); await c.clickSel('.shot-close');
      await c.click('Approve'); await c.click('Approve and record');
      await must(c, `${pathIs('/\\/payments\\/[0-9a-f-]{36}$/')} && document.body.innerText.includes('Receipt number') && document.body.innerText.includes('Share on WhatsApp')`, 'approving did not open the receipt');
      const r = await c.api('GET', `/payment-submissions?status=verified&property_id=${c.ids.hostel}&limit=50`);
      if (!r.body.submissions.some((x) => x.utr_number === utr && x.payment)) throw new Error('the claim is not approved');
    });
    flow('flow:p1:approve-large', {}, async (c) => {
      const l = await lease(c, '17');
      const token = await link(c, l.id);
      const utr = newUtr();
      const sent = await claim(c, token, utr, 500000, false);
      if (sent.status !== 201) throw new Error(`claim refused: ${JSON.stringify(sent.body)}`);
      await c.open('/verify', { property: 'hostel' });
      await must(c, `document.body.innerText.includes(${JSON.stringify(utr)})`, 'the claim did not show');
      await c.click('Approve'); await c.fill('Amount to record', '99999999'); await c.click('Approve and record');
      await must(c, `document.body.innerText.includes('more than 12 months of rent') && document.body.innerText.includes('Yes, approve')`, 'the large amount was not stopped');
      await c.click('No, change it'); await must(c, `!document.body.innerText.includes('Yes, approve')`, 'No, change it did not close the step');
      await c.click('Approve and record'); await must(c, `document.body.innerText.includes('Yes, approve')`, 'the step did not come back');
      await c.clickSel('.inline-error .btn.danger');
      await must(c, `${pathIs('/\\/payments\\/[0-9a-f-]{36}$/')} && document.body.innerText.includes('Receipt number')`, 'confirming the large amount did not open the receipt');
    });
    flow('flow:p1:reject-resubmit', {}, async (c) => {
      const l = await lease(c, '17');
      const token = await link(c, l.id);
      const utr = newUtr();
      const sent = await claim(c, token, utr, 700000, false);
      if (sent.status !== 201) throw new Error(`claim refused: ${JSON.stringify(sent.body)}`);
      await c.open('/verify', { property: 'hostel' });
      await must(c, `document.body.innerText.includes(${JSON.stringify(utr)})`, 'the claim did not show');
      await c.click('Reject'); await c.click('Reject');
      await must(c, `document.body.innerText.includes('Write a reason')`, 'a reject with no reason was not stopped');
      await c.fill('Why are you rejecting it', 'T2 Walk not in my bank'); await c.clickSel('form.decide button[type=submit]');
      await must(c, `!document.body.innerText.includes(${JSON.stringify(utr)}) || document.body.innerText.includes('Nothing to verify')`, 'the rejected claim is still waiting');
      await c.click('Rejected'); await must(c, `document.body.innerText.includes('T2 Walk not in my bank')`, 'the rejected list lacks the reason');
      // the same UTR can be sent again, now through the page itself
      await c.open(`/pay/${token}`, { auth: false });
      await payFill(c, utr, '7000'); await c.click('Send to my owner');
      await must(c, `document.body.innerText.includes('Sent to your owner')`, 'the rejected UTR could not be sent again');
    });
  }

  // overlays and special states
  add('sheet:property', { property: 'hostel', only: (vp) => vp.w < 768, skipBottom: true }, async (c) => {
    await c.open('/home', { property: 'hostel' }); await c.clickSel('.switcher'); await c.sleep(300);
    await must(c, `document.body.innerText.includes('All properties (consolidated)') && document.body.innerText.includes('Add property')`, 'the switcher sheet lacks the All option or Add property');
  });
  add('menu:property', { property: 'hostel', only: (vp) => vp.w >= 768, skipBottom: true }, async (c) => {
    await c.open('/home', { property: 'hostel' }); await c.clickSel('.switcher.desk'); await c.sleep(300);
    await must(c, `document.body.innerText.includes('All properties (consolidated)')`, 'the switcher menu lacks the All option');
  });
  add('sheet:more', { only: (vp) => vp.w < 768, skipBottom: true }, async (c) => { await c.open('/home', { property: 'mixed' }); await c.click('More'); await c.sleep(300); });
  add('sheet:more-install', { only: (vp) => vp.w < 768, skipBottom: true }, async (c) => { await c.open('/home', { property: 'mixed' }); await c.fireInstall(); await c.click('More'); await c.sleep(300); });
  add('menu:user', { only: (vp) => vp.w >= 768, skipBottom: true }, async (c) => { await c.open('/home', { property: 'mixed' }); await c.fireInstall(); await c.clickSel('.user-card'); await c.sleep(300); });
  add('pwa:update-bar', { property: 'mixed', skipBottom: true }, async (c) => { await c.open('/home', { property: 'mixed' }); await c.ev(`window.dispatchEvent(new Event('crawlup:show-update')); 1`); await c.sleep(300); });
  add('pwa:offline', { property: 'mixed', skipBottom: true }, async (c) => { await c.open('/home', { property: 'mixed' }); await c.offline(true); await c.sleep(500); });
  add('pwa:ios-hint', { property: 'mixed', skipBottom: true }, async (c) => { await c.setUA(IOS_UA); await c.open('/home', { property: 'mixed' }); await c.until(`document.body.innerText.includes('Add to Home Screen')`); });
  add('pwa:all-banners', { property: 'mixed', skipBottom: true }, async (c) => {
    await c.setUA(IOS_UA); await c.open('/home', { property: 'mixed' });
    await c.ev(`window.dispatchEvent(new Event('crawlup:show-update')); 1`); await c.offline(true); await c.sleep(500);
  });
  add('state:loading', { property: 'hostel', noWait: true, skipBottom: true }, async (c) => {
    c.mock('GET', /\/structure$/, 200, { property: {}, buildings: [], meter_groups: [] }, 4000);
    await c.open('/rooms', { property: 'hostel', wait: false }); await c.sleep(500);
  });
  add('state:error', { skipBottom: true }, async (c) => { c.mock('GET', /^\/properties$/, 500, { error: 'internal error' }); await c.open('/home'); await c.until(`document.body.innerText.includes('Try again') || document.body.innerText.includes('Retry')`); });
  add('state:no-property', {}, async (c) => {
    c.mock('GET', /^\/properties$/, 200, { properties: [] });
    await c.open('/home');
    await must(c, `location.pathname === '/properties/new'`, 'an owner with no property is not sent to the Add property wizard');
    await must(c, `!![...document.querySelectorAll('.type-card')].length && ![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Cancel' || b.textContent.trim() === 'Skip')`, 'first login must show the type cards and no Cancel or Skip');
  });
  add('state:session-error', { skipBottom: true }, async (c) => { c.mock('GET', /\/auth\/me$/, 503, { error: 'unavailable' }); await c.open('/home'); await c.sleep(600); });
  add('state:tenant-role', {}, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, { user: { public_id: 'u', name: 'వెంకట సత్యనారాయణ మూర్తి చిట్టిబాబు', role: 'tenant', phone: '+910000000099' }, account: { public_id: 'a', name: 'Stress Test Owner', plan: 'trial', status: 'active' } });
    await c.open('/home'); await c.sleep(600);
  });
  add('not-found', { auth: false }, async (c) => { await c.open('/this/route/does/not/exist', { auth: false }); await must(c, `document.body.innerText.includes('Page not found')`, 'Not found screen did not show'); });
  add('not-found:signed-in', { property: 'hostel' }, async (c) => { await c.open('/this/route/does/not/exist', { property: 'hostel' }); await must(c, `document.body.innerText.includes('Go to dashboard')`, 'Not found screen did not offer the dashboard'); });
  // The login screens show the iPhone hint (iPhone has no install button), the install banner while the browser offers the prompt, and the same support block.
  add('login:ios-hint', { auth: false, skipBottom: true }, async (c) => {
    await c.setUA(IOS_UA); await c.open('/login-host', { auth: false });
    await c.until(`document.body.innerText.includes('Add to Home Screen')`);
  });
  add('login-host:install-banner', { auth: false, forms: true }, async (c) => {
    await c.open('/login-host', { auth: false });
    await c.ev(`window.dispatchEvent(new Event('beforeinstallprompt'))`);
    await c.until(`document.body.innerText.includes('Install CrawlUP PWA for offline access') && document.body.innerText.includes('Install App')`);
    await must(c, `document.body.innerText.includes('Need help?') && document.body.innerText.includes('Privacy Policy') && document.body.innerText.includes('Terms of Service') && document.body.innerText.includes('By continuing you agree to the Terms and Privacy Policy') && Boolean(document.querySelector('.wa-float'))`, 'the host login lost its support block or the floating WhatsApp button');
  });

  // ---- Brick U4: property setup, switcher, settings --------------------------------------------------------------
  const clickCard = (c, title) => c.ev(`(() => { const b = [...document.querySelectorAll('.type-card')].find((x) => x.querySelector('.tc-title').textContent.trim() === ${JSON.stringify(title)}); if (!b) return 'not found'; b.click(); return 'ok'; })()`);
  const TYPE_TITLE = { pg: 'PG or hostel', residential: 'Apartments', commercial: 'Commercial', independent_house: 'Independent house', mixed_use: 'Mixed use', coworking: 'Co-working' };
  const fillDetails = async (c, name = 'U4 Walk Residency') => {
    await c.type('input[placeholder="Sri Lakshmi Residency"]', name);
    await c.type('input[placeholder="Hyderabad"]', 'Hyderabad');
    await c.type('input[placeholder="500072"]', '500072');
  };
  const toStep = async (c, type, step, name) => {
    await c.open('/properties/new', { property: 'hostel' });
    await clickCard(c, TYPE_TITLE[type]);
    if (step >= 2) { await c.click('Continue'); await c.sleep(150); }
    if (step >= 3) { await fillDetails(c, name); await c.click('Continue'); await c.sleep(200); await must(c, `document.body.innerText.includes('Set up the basics')`, 'step 3 did not open'); }
  };
  const STAFF_ME = { user: { public_id: 'u-staff', name: 'Staff Member', role: 'staff', phone: '+910000000098' }, account: { public_id: 'a', name: 'Stress Test Owner', plan: 'trial', status: 'active' } };

  add('wizard:step1', { property: 'hostel', skipBottom: true }, async (c) => {
    await c.open('/properties/new', { property: 'hostel' });
    await must(c, `document.querySelectorAll('.type-card').length === 6`, 'step 1 must show exactly six type cards');
    await must(c, `[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Cancel')`, 'a later add must offer Cancel');
  });
  add('wizard:step1-picked', { property: 'hostel' }, async (c) => { await c.open('/properties/new', { property: 'hostel' }); await clickCard(c, 'Mixed use'); });
  add('wizard:step1-error', { property: 'hostel' }, async (c) => { await c.open('/properties/new', { property: 'hostel' }); await c.click('Continue'); await must(c, `document.body.innerText.includes('Pick the kind of property')`, 'no error for a missing type'); });
  add('wizard:step2', { property: 'hostel', forms: true }, async (c) => { await toStep(c, 'commercial', 2); });
  add('wizard:step2-errors', { property: 'hostel', forms: true }, async (c) => { await toStep(c, 'commercial', 2); await c.click('Continue'); await must(c, `document.body.innerText.includes('Enter the 6 digit pincode')`, 'step 2 shows no pincode error'); });
  add('wizard:step2-long', { property: 'hostel', forms: true }, async (c) => {
    await toStep(c, 'pg', 2);
    await c.type('input[placeholder="Sri Lakshmi Residency"]', 'Sri Venkateswara Sai Residency Boys Hostel Near Kukatpally Metro Station Phase Two Extension');
    await c.type('input[placeholder="Hyderabad"]', 'Kukatpally Housing Board Colony Phase Two Extension');
    await c.type('input[placeholder="500072"]', '500072');
  });
  const clickSwitch = (c, text) => c.ev(`(() => { const b = [...document.querySelectorAll('[role=switch]')].find((x) => document.getElementById(x.getAttribute('aria-labelledby')).textContent.includes(${JSON.stringify(text)})); if (!b) return 'not found'; b.click(); return b.getAttribute('aria-checked'); })()`);
  // Every property type shows the same visible toggles and nothing is on by itself (only part months are charged by the day).
  for (const t of Object.keys(TYPE_TITLE)) {
    add(`wizard:step3:${t}`, { property: 'hostel', forms: true, zoom: t === 'commercial' }, async (c) => {
      await toStep(c, t, 3);
      await must(c, `['Charge GST on rent', 'Raise the rent every year', 'Charge rent by the day', 'Use a different UPI'].every((x) => document.body.innerText.includes(x))`, `a toggle is missing for ${t}`);
      if (await c.ev(`document.body.innerText.includes('More options')`)) throw new Error('a toggle is still hidden under More options');
      const on = await c.ev(`[...document.querySelectorAll('[role=switch][aria-checked=true]')].map((b) => document.getElementById(b.getAttribute('aria-labelledby')).textContent)`);
      if (on.length !== 1 || !on[0].includes('by the day')) throw new Error(`for ${t} only part months may start on, found ${JSON.stringify(on)}`);
      if (await c.ev(`document.body.innerText.includes('GST rate')`)) throw new Error('the GST rates show while GST is off');
    });
  }
  add('wizard:step3:gst-on', { property: 'hostel', forms: true }, async (c) => {
    await toStep(c, 'pg', 3);
    await clickSwitch(c, 'Charge GST on rent'); await c.sleep(200);
    await must(c, `[...document.querySelectorAll('[aria-labelledby=cfg-gst] .chip')].map((b) => b.textContent.trim()).join() === '5%,12%,18%,28%' && document.querySelector('[aria-labelledby=cfg-gst] .chip[aria-pressed=true]').textContent.trim() === '18%'`, 'turning GST on must show the rate chips with 18 percent pre selected');
  });
  add('wizard:step3:esc-on', { property: 'hostel', forms: true }, async (c) => {
    await toStep(c, 'commercial', 3);
    await clickSwitch(c, 'Raise the rent every year'); await c.sleep(200);
    await must(c, `document.body.innerText.includes('Increase in percent') && document.body.innerText.includes('Every how many months')`, 'the yearly increase fields do not show when it is turned on');
  });
  add('wizard:step3:everything-on', { property: 'hostel', forms: true }, async (c) => {
    await toStep(c, 'mixed_use', 3);
    await c.ev(`(() => { for (const b of document.querySelectorAll('[role=switch]')) if (b.getAttribute('aria-checked') === 'false') b.click(); return 1; })()`);
    await c.sleep(200);
    await c.type('input[placeholder="Shop"]', 'Shutter');
    await c.type('input[placeholder="Shops"]', 'Shutters');
  });
  add('wizard:step3:errors', { property: 'hostel', forms: true }, async (c) => {
    await toStep(c, 'pg', 3);
    await c.ev(`(() => { const b = [...document.querySelectorAll('[role=switch]')].find((x) => x.getAttribute('aria-labelledby') && document.getElementById(x.getAttribute('aria-labelledby')).textContent.includes('every year')); b.click(); return 1; })()`);
    await c.sleep(150);
    await c.ev(`(() => { const i = [...document.querySelectorAll('input')].find((x) => x.closest('.field') && x.closest('.field').textContent.includes('Increase in percent')); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '99'); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await c.click('Create property'); await c.sleep(200);
    await must(c, `document.body.innerText.includes('Enter a percent from 0.01 to 50')`, 'a bad yearly increase shows no error');
  });
  add('wizard:step3:no-account-upi', { property: 'hostel', forms: true }, async (c) => {
    c.mock('GET', /\/account\/me$/, 200, { account: { public_id: 'a', name: 'Stress Test Owner', plan: 'trial', status: 'active', default_upi_vpa: null, payee_name: null } });
    await toStep(c, 'pg', 3);
    await must(c, `document.body.innerText.includes('You have no account UPI yet')`, 'the no account UPI message is missing');
  });
  add('wizard:step3:with-account-upi', { property: 'hostel', forms: true }, async (c) => {
    c.mock('GET', /\/account\/me$/, 200, { account: { public_id: 'a', name: 'Stress Test Owner', plan: 'trial', status: 'active', default_upi_vpa: 'stress.owner.long.account.name@okaxis', payee_name: 'Stress' } });
    await toStep(c, 'pg', 3);
    await must(c, `document.body.innerText.includes('stress.owner.long.account.name@okaxis')`, 'the account UPI is not shown');
  });
  add('wizard:api-error', { property: 'hostel', forms: true }, async (c) => {
    c.mock('POST', /^\/properties$/, 400, { error: 'pincode must be exactly 6 digits' });
    await toStep(c, 'pg', 3);
    await c.click('Create property');
    await must(c, `document.body.innerText.includes('Property details') && document.body.innerText.includes('pincode must be exactly 6 digits')`, 'an API error must return to the step with the field and show the message');
  });
  add('wizard:staff', { property: 'hostel' }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    await c.open('/properties/new', { property: 'hostel' });
    await must(c, `location.pathname === '/home'`, 'staff must not reach the Add property wizard');
  });
  add('nav:add-property-phone', { property: 'hostel', only: (vp) => vp.w < 768, skipBottom: true }, async (c) => {
    await c.open('/home', { property: 'hostel' }); await c.click('More'); await c.sleep(250);
    await must(c, `[...document.querySelectorAll('.sheet a')].some((a) => a.textContent.trim() === 'Add property')`, 'the More sheet has no Add property');
    await c.click('Add property'); await must(c, `location.pathname === '/properties/new'`, 'Add property did not open the wizard');
    await c.click('Cancel'); await must(c, `location.pathname === '/home'`, 'Cancel did not return to where the user was');
  });
  add('nav:add-property-desktop', { property: 'hostel', only: (vp) => vp.w >= 768, skipBottom: true }, async (c) => {
    await c.open('/rooms', { property: 'hostel' });
    await must(c, `!!document.querySelector('a.add-property')`, 'the side navigation has no Add property');
    await c.clickSel('a.add-property'); await must(c, `location.pathname === '/properties/new'`, 'Add property did not open the wizard');
    await c.click('Cancel'); await must(c, `location.pathname === '/rooms'`, 'Cancel did not return to where the user was');
  });
  add('nav:staff-no-add', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    await c.open('/home', { property: 'hostel' });
    if (await c.ev(`window.innerWidth < 768`)) { await c.click('More'); await c.sleep(250); }
    if (await c.ev(`[...document.querySelectorAll('.sheet a, a.add-property')].some((a) => a.textContent.includes('Add property'))`)) throw new Error('staff sees Add property in the navigation');
  });
  add('switcher:all-dashboard', { property: 'all', zoom: false }, async (c) => {
    await c.open('/home', { property: 'all' });
    await must(c, `document.body.innerText.includes('Properties') && document.body.innerText.includes('All properties')`, 'the All view dashboard shows no property list');
  });
  add('switcher:pick', { property: 'all', skipBottom: true }, async (c) => {
    await c.open('/home', { property: 'all' });
    await c.clickSel('.switcher'); await c.sleep(250);
    await c.ev(`(() => { const b = [...document.querySelectorAll('.switch-choice')].find((x) => x.textContent.includes('Stress Apartments')); b.click(); return 1; })()`);
    await c.sleep(500);
    await must(c, `localStorage.getItem('crawlup_property') !== 'all' && !!document.querySelector('.switcher') && document.querySelector('.switcher').textContent.includes('Stress Apartments')`, 'picking a property did not select it');
  });
  add('switcher:every-screen', { property: 'hostel', skipBottom: true }, async (c) => {
    for (const path of ['/rooms', '/rent', '/activity', '/tenants', '/reports']) {
      await c.open(path, { property: 'hostel' });
      await must(c, `!!document.querySelector('.switcher')`, `no property switcher on ${path}`);
    }
  });
  add('rooms:all-view', { property: 'all' }, async (c) => {
    await c.open('/rooms', { property: 'all' });
    await must(c, `document.body.innerText.includes('Pick a property') && document.querySelector('h1').textContent.trim() === 'Units'`, 'the All view of Rooms must say Units and ask for a property');
  });
  add('rooms:commercial', { property: 'commercial' }, async (c) => {
    await c.open('/rooms', { property: 'commercial' });
    const text = await c.ev(`document.body.innerText`);
    if (/per bed|sharing|No beds created|Bed /i.test(text)) throw new Error('a shop or office card still shows bed wording');
    if (!/Shop 1/.test(text) || !/Office/.test(text)) throw new Error('shop and office cards are missing');
  });
  add('rooms:coworking', { property: 'coworking' }, async (c) => {
    await c.open('/rooms', { property: 'coworking' });
    await must(c, `document.body.innerText.includes('per desk / month') && document.body.innerText.includes('Cabin')`, 'desk hall and cabin cards are missing');
  });
  add('rooms:mixed-kinds', { property: 'mixed' }, async (c) => {
    await c.open('/rooms', { property: 'mixed' });
    await must(c, `document.querySelector('h1').textContent.trim() === 'Units'`, 'a mixed use property must read Units');
  });
  add('settings:owner', { property: 'hostel', forms: true, zoom: true }, async (c) => {
    await c.open('/properties/settings', { property: 'hostel' });
    await must(c, `document.body.innerText.includes('Changes apply to new bills and new tenancies, not to existing ones.') && [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Save settings') && document.body.innerText.includes('Charge GST on rent')`, 'owner settings lack the note, the Save button or the GST toggle');
  });
  add('settings:commercial', { property: 'commercial', forms: true }, async (c) => {
    await c.open('/properties/settings', { property: 'commercial' });
    await must(c, `document.body.innerText.includes('Charge GST on rent')`, 'commercial settings lack GST');
  });
  add('settings:staff', { property: 'hostel', forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    await c.open('/properties/settings', { property: 'hostel' });
    await must(c, `document.body.innerText.includes('Only the owner can change these settings') && ![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Save settings') && [...document.querySelectorAll('.wiz-form input')].every((i) => i.disabled)`, 'staff settings must be read only');
  });
  add('settings:all-view', { property: 'all' }, async (c) => { await c.open('/properties/settings', { property: 'all' }); await must(c, `document.body.innerText.includes('Pick a property')`, 'settings in the All view must ask for a property'); });

  // Flows that really create data. Opt in with --flows. They create six properties named "U4 Walk <type>" and remove them again.
  if (withFlows) {
    for (const t of Object.keys(TYPE_TITLE)) {
      add(`flow:create:${t}`, { property: 'hostel', skipBottom: true }, async (c) => {
        const name = `U4 Walk ${t}`;
        const removeLeftovers = () => c.ev(`(async () => { const h = { Authorization: 'Bearer ' + localStorage.getItem('crawlup_token') }; const r = await (await fetch('/api/v1/properties', { headers: h })).json(); for (const p of r.properties.filter((x) => x.name === ${JSON.stringify(name)})) await fetch('/api/v1/properties/' + p.public_id, { method: 'DELETE', headers: h }); return 1; })()`);
        await c.open('/properties/new', { property: 'hostel' });
        await removeLeftovers();
        try {
          await clickCard(c, TYPE_TITLE[t]); await c.click('Continue'); await c.sleep(150);
          await fillDetails(c, name); await c.click('Continue'); await c.sleep(200);
          await c.click('Create property');
          await must(c, `location.pathname === '/rooms' && document.body.innerText.includes('Property created')`, `creating a ${t} property did not open its Rooms screen with the first-unit prompt`);
          await must(c, `document.querySelector('.switcher') && document.querySelector('.switcher').textContent.includes(${JSON.stringify(name)})`, 'the new property is not the selected one');
        } finally {
          await removeLeftovers();
        }
      });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Brick U6: manage units and properties, Team, Account
  // ---------------------------------------------------------------------------------------------
  const manageBtn = (c, match = '') => c.ev(`(() => { const b = [...document.querySelectorAll('button[aria-label^="Manage "]')].find((x) => x.getAttribute('aria-label').includes(${JSON.stringify(match)})); if (!b) return 'not found'; b.click(); return 'ok'; })()`);
  const dlgBtn = (c, label) => c.ev(`(() => { const b = [...document.querySelectorAll('.dlg button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)}); if (!b) return 'not found'; b.click(); return 'ok'; })()`);
  const dlgBtnStarts = (c, label) => c.ev(`(() => { const b = [...document.querySelectorAll('.dlg button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!b) return 'not found'; b.click(); return 'ok'; })()`);
  const dlgHas = (text) => `!!document.querySelector('.dlg') && document.querySelector('.dlg').innerText.includes(${JSON.stringify(text)})`;
  const dlgFill = (c, label, value) => c.ev(`(() => { const l = [...document.querySelectorAll('.dlg label')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!l) return 'label not found'; const el = document.getElementById(l.htmlFor); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return 'ok'; })()`);
  const allRooms = (st) => st.buildings.flatMap((b) => b.floors.flatMap((f) => f.rooms.map((r) => ({ ...r, floorId: f.public_id }))));
  const structureOf = async (c, key) => (await c.api('GET', `/properties/${c.ids[key]}/structure`)).body;
  const STAFF_ME_PW = (has) => ({ user: { ...STAFF_ME.user, has_password: has }, account: STAFF_ME.account });
  const OWNER_ME = (has) => ({ user: { public_id: 'u-owner', name: 'Stress Test Owner', role: 'owner', phone: '+910000000099', has_password: has }, account: { public_id: 'a', name: 'Stress Test Owner', plan: 'trial', status: 'active' } });
  const withInactive = async (c, all = false) => {
    const list = (await c.api('GET', '/properties')).body;
    const extra = { ...list.properties[0], public_id: uuidN(901), name: 'Old Annex Block Near The Metro Station Long Name', city: 'Secunderabad', status: 'inactive', counts: { units: 0, beds: 0 } };
    return { properties: all ? list.properties.map((p) => ({ ...p, status: 'inactive' })).concat([extra]) : [...list.properties, extra] };
  };

  add('u6:rooms:manage-bedroom', { property: 'hostel', skipBottom: true }, async (c) => {
    await c.open('/rooms', { property: 'hostel' }); await manageBtn(c);
    await must(c, `${dlgHas('Edit')} && ${dlgHas('Hold or release beds')} && ${dlgHas('Mark inactive')} && ${dlgHas('Delete')}`, 'the unit menu lacks an action');
  });
  add('u6:rooms:manage-flat', { property: 'apartments', skipBottom: true }, async (c) => {
    await c.open('/rooms', { property: 'apartments' }); await manageBtn(c);
    await must(c, `${dlgHas('Edit')} && ${dlgHas('Mark inactive')} && ${dlgHas('Delete')} && !(${dlgHas('Hold or release')})`, 'a whole unit offers beds or lacks an action');
  });
  add('u6:rooms:manage-staff', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    await c.open('/rooms', { property: 'hostel' }); await manageBtn(c);
    await must(c, `${dlgHas('Edit')} && ${dlgHas('Delete')}`, 'staff lack the unit menu');
  });
  add('u6:rooms:hold-beds', { property: 'hostel', skipBottom: true }, async (c) => {
    await c.open('/rooms', { property: 'hostel' }); await manageBtn(c); await dlgBtn(c, 'Hold or release beds');
    await must(c, `${dlgHas('A held bed stays free')} && document.querySelectorAll('.bedrow').length > 0`, 'the hold dialog did not list the beds');
  });
  add('u6:rooms:hold-409', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('PATCH', /\/beds\/[^/]+$/, 409, { error: 'this bed has an open tenancy, end the tenancy to free it' });
    const st = await structureOf(c, 'hostel');
    const room = allRooms(st).find((r) => r.rent_basis === 'per_bed');
    for (const b of st.buildings) for (const f of b.floors) for (const r of f.rooms) if (r.public_id === room.public_id) { r.beds[0].status = 'vacant'; r.beds[0].tenant = null; }
    c.mock('GET', /\/properties\/[^/]+\/structure$/, 200, st);
    await c.open('/rooms', { property: 'hostel' }); await manageBtn(c, room.name); await dlgBtn(c, 'Hold or release beds');
    await c.ev(`(() => { const b = document.querySelector('.bedrow button'); if (b) b.click(); return 1; })()`);
    await must(c, `${dlgHas('end the tenancy to free it')}`, 'the bed refusal did not show');
  });
  add('u6:rooms:delete-confirm', { property: 'hostel', skipBottom: true }, async (c) => {
    await c.open('/rooms', { property: 'hostel' }); await manageBtn(c); await dlgBtn(c, 'Delete');
    await must(c, `${dlgHas('This can not be undone')} && ${dlgHas('has ever had a tenant')}`, 'the delete question lacks what is removed');
  });
  add('u6:rooms:delete-409', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('DELETE', /\/rooms\/[^/]+$/, 409, { error: 'this room has tenancy history and can not be deleted, set it to inactive instead' });
    await c.open('/rooms', { property: 'hostel' }); await manageBtn(c); await dlgBtn(c, 'Delete'); await dlgBtn(c, 'Delete');
    await must(c, `${dlgHas('tenancy history')} && ${dlgHas('Mark inactive instead')}`, 'the refused delete did not offer Mark inactive instead');
  });
  add('u6:rooms:inactive-409', { property: 'apartments', skipBottom: true }, async (c) => {
    c.mock('PATCH', /\/rooms\/[^/]+$/, 409, { error: 'this unit has 1 open tenancy, end it before marking it inactive' });
    await c.open('/rooms', { property: 'apartments' }); await manageBtn(c); await dlgBtn(c, 'Mark inactive'); await dlgBtn(c, 'Mark inactive');
    await must(c, `${dlgHas('1 open tenancy')}`, 'the open tenancy refusal did not show');
  });
  add('u6:rooms:inactive-card', { property: 'apartments', skipBottom: true }, async (c) => {
    const st = await structureOf(c, 'apartments');
    const flat = allRooms(st)[0];
    for (const b of st.buildings) for (const f of b.floors) for (const r of f.rooms) if (r.public_id === flat.public_id) r.status = 'inactive';
    c.mock('GET', /\/properties\/[^/]+\/structure$/, 200, st);
    await c.open('/rooms', { property: 'apartments' });
    await must(c, `!!document.querySelector('.occ-chip.inactive') && !!document.querySelector('.room-card.is-inactive')`, 'an inactive unit is not marked');
    await manageBtn(c); await must(c, `${dlgHas('Mark active')}`, 'an inactive unit offers no Mark active');
  });
  add('u6:rooms:floor-sheet', { property: 'hostel', skipBottom: true }, async (c) => {
    await c.open('/rooms', { property: 'hostel' }); await c.click('Manage floors and buildings');
    await must(c, `${dlgHas('Rename floor')} && ${dlgHas('Delete floor')} && ${dlgHas('Add a building')} && ${dlgHas('Rename building')}`, 'the floor menu lacks an action');
  });
  add('u6:rooms:rename-floor', { property: 'hostel', forms: true, skipBottom: true }, async (c) => {
    await c.open('/rooms', { property: 'hostel' }); await c.click('Manage floors and buildings'); await dlgBtnStarts(c, 'Rename floor');
    await must(c, `${dlgHas('Floor name')}`, 'the rename field did not show');
  });
  add('u6:rooms:add-building', { property: 'hostel', forms: true, skipBottom: true }, async (c) => {
    await c.open('/rooms', { property: 'hostel' }); await c.click('Manage floors and buildings'); await dlgBtn(c, 'Add a building');
    await must(c, `${dlgHas('Building name')}`, 'the add building field did not show');
    await dlgBtn(c, 'Add building'); await must(c, `${dlgHas('Enter a name.')}`, 'an empty name was not stopped');
  });
  add('u6:rooms:delete-floor-409', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('DELETE', /\/floors\/[^/]+$/, 409, { error: 'this floor has tenancy history and can not be deleted, set its units to inactive instead' });
    await c.open('/rooms', { property: 'hostel' }); await c.click('Manage floors and buildings'); await dlgBtnStarts(c, 'Delete floor'); await dlgBtn(c, 'Delete floor');
    await must(c, `${dlgHas('set its units to inactive instead')}`, 'the refused floor delete did not show its reason');
  });
  add('u6:edit:flat', { property: 'apartments', forms: true }, async (c) => {
    const flat = allRooms(await structureOf(c, 'apartments'))[0];
    await c.open(`/rooms/${flat.public_id}/edit`, { property: 'apartments' });
    await must(c, `[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Save changes') && !document.body.innerText.includes('What are you adding?') && document.body.innerText.includes('A unit stays on its floor')`, 'the edit form is not filled in or still offers the kind');
    const named = await c.ev(`[...document.querySelectorAll('input')].some((i) => i.value === ${JSON.stringify(flat.name)})`);
    if (!named) throw new Error('the name is not filled in');
  });
  add('u6:edit:bedroom', { property: 'hostel', forms: true }, async (c) => {
    const room = allRooms(await structureOf(c, 'hostel')).find((r) => r.rent_basis === 'per_bed');
    await c.open(`/rooms/${room.public_id}/edit`, { property: 'hostel' });
    await must(c, `document.body.innerText.includes('not added or removed here') && !document.body.innerText.includes('Sharing type')`, 'the bed room edit offers sharing or beds');
  });
  add('u6:edit:error-409', { property: 'apartments', forms: true }, async (c) => {
    const flat = allRooms(await structureOf(c, 'apartments'))[0];
    c.mock('PATCH', /\/rooms\/[^/]+$/, 409, { error: 'this room has tenancy history, its rent basis can no longer be changed' });
    await c.open(`/rooms/${flat.public_id}/edit`, { property: 'apartments' });
    const rentLabel = await c.ev(`(() => { const l = [...document.querySelectorAll('label')].find((x) => /per month/.test(x.textContent)); return l ? l.textContent.trim().slice(0, 12) : ''; })()`);
    await c.fill(rentLabel || 'Fixed rent', '12345'); await c.click('Save changes');
    await must(c, `document.body.innerText.includes('its rent basis can no longer be changed')`, 'the 409 text did not show');
  });
  add('u6:edit:missing', { property: 'apartments' }, async (c) => { await c.open(`/rooms/${uuidN(404)}/edit`, { property: 'apartments' }); await must(c, `document.body.innerText.includes('Unit not found')`, 'the missing unit state did not show'); });

  add('u6:settings:owner-manage', { property: 'hostel', forms: true, zoom: true }, async (c) => {
    await c.open('/properties/settings', { property: 'hostel' });
    await must(c, `document.body.innerText.includes('Property details') && document.body.innerText.includes('Hide or delete this property') && document.body.innerText.includes('Mark property inactive') && document.body.innerText.includes('Delete property')`, 'the owner lacks the property management cards');
  });
  add('u6:settings:staff-manage', { property: 'hostel', forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    await c.open('/properties/settings', { property: 'hostel' });
    await must(c, `document.body.innerText.includes('Property details') && !document.body.innerText.includes('Hide or delete this property')`, 'staff see hide or delete, or lack the details');
  });
  add('u6:settings:details-error', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/properties/settings', { property: 'hostel' }); await c.fill('Pincode', '12'); await c.click('Save details');
    await must(c, `document.body.innerText.includes('A pincode has exactly 6 digits')`, 'a bad pincode was not stopped');
  });
  add('u6:settings:inactive-confirm', { property: 'hostel', skipBottom: true }, async (c) => {
    await c.open('/properties/settings', { property: 'hostel' }); await c.click('Mark property inactive');
    await must(c, `${dlgHas('disappears from the switcher')} && ${dlgHas('still living in it')}`, 'the hide question lacks its words');
  });
  add('u6:settings:inactive-409', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('PATCH', /\/properties\/[^/]+$/, 409, { error: 'this property has 3 open tenancies, end them before marking the property inactive' });
    await c.open('/properties/settings', { property: 'hostel' }); await c.click('Mark property inactive'); await dlgBtn(c, 'Mark inactive');
    await must(c, `${dlgHas('3 open tenancies')}`, 'the open tenancies refusal did not show');
  });
  add('u6:settings:delete-409', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('DELETE', /\/properties\/[^/]+$/, 409, { error: 'this property has tenancy history and can not be deleted, set it to inactive instead' });
    await c.open('/properties/settings', { property: 'hostel' }); await c.click('Delete property'); await dlgBtn(c, 'Delete property');
    await must(c, `${dlgHas('tenancy history')} && ${dlgHas('Mark inactive instead')}`, 'the refused delete did not offer Mark inactive instead');
  });
  add('u6:settings:inactive-group', { property: 'hostel' }, async (c) => {
    c.mock('GET', /^\/properties$/, 200, await withInactive(c));
    await c.open('/properties/settings', { property: 'hostel' }); await c.clickSel('.inactive-group summary');
    await must(c, `document.body.innerText.includes('Inactive properties (1)') && document.body.innerText.includes('Old Annex Block') && !![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Mark active')`, 'the inactive group did not list the property with Mark active');
  });
  add('u6:settings:inactive-group-staff', { property: 'hostel' }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); c.mock('GET', /^\/properties$/, 200, await withInactive(c));
    await c.open('/properties/settings', { property: 'hostel' }); await c.clickSel('.inactive-group summary');
    await must(c, `document.body.innerText.includes('Only the owner can show or delete a property') && ![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Mark active')`, 'staff can act on inactive properties');
  });
  add('u6:switcher:inactive', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('GET', /^\/properties$/, 200, await withInactive(c));
    await c.open('/home', { property: 'hostel' }); await c.clickSel('.switcher'); await c.sleep(300);
    await c.clickSel('.switch-inactive summary'); await c.sleep(150);
    await must(c, `document.body.innerText.includes('Inactive properties (1)') && document.body.innerText.includes('Old Annex Block')`, 'the switcher lacks the Inactive group');
    if (await c.ev(`[...document.querySelectorAll('[role=option]')].some((o) => o.textContent.includes('Old Annex'))`)) throw new Error('an inactive property can be picked in the switcher');
  });
  add('u6:settings:all-inactive', { property: 'hostel' }, async (c) => {
    c.mock('GET', /^\/properties$/, 200, await withInactive(c, true));
    await c.open('/home', { property: 'hostel' });
    await must(c, `document.body.innerText.includes('All your properties are inactive')`, 'the all inactive state did not show');
    await c.click('Open Property settings');
    await must(c, `location.pathname === '/properties/settings' && document.body.innerText.includes('Inactive properties')`, 'Property settings is not reachable when every property is inactive');
  });

  // Team and Account
  const realTeam = async (c) => (await c.api('GET', '/staff')).body;
  const LONG_STAFF = (n, o = {}) => ({ public_id: uuidN(800 + n), name: 'Venkata Satyanarayana Murthy Chittibabu Sri Venkateswara', phone: '+919876543210', role: 'staff', status: 'active', has_password: false, created_at: '2026-11-20T08:30:00.000Z', ...o });
  add('u6:team:empty', { skipBottom: true }, async (c) => {
    const real = await realTeam(c);
    c.mock('GET', /^\/staff$/, 200, { staff: [], abilities: real.abilities });
    await c.open('/team'); await must(c, `document.body.innerText.includes('No staff yet') && document.body.innerText.includes('What staff can do')`, 'the empty team did not show');
  });
  add('u6:team:list', { zoom: true }, async (c) => {
    const real = await realTeam(c);
    c.mock('GET', /^\/staff$/, 200, { staff: [LONG_STAFF(1), LONG_STAFF(2, { name: 'శ్రీ వేంకటేశ్వర సాయి', status: 'inactive', phone: '+919000000002' }), LONG_STAFF(3, { name: 'Ravi', phone: '+916000000003' })], abilities: real.abilities });
    await c.open('/team'); await must(c, `document.querySelectorAll('.staff-item').length === 3 && document.body.innerText.includes('Reactivate') && document.body.innerText.includes('Reverse a payment')`, 'the team list did not show');
  });
  add('u6:team:abilities-from-server', {}, async (c) => {
    const real = await realTeam(c);
    c.mock('GET', /^\/staff$/, 200, { staff: [], abilities: { can: ['Do the first thing'], cannot: ['Do the second thing'] } });
    await c.open('/team'); await must(c, `document.body.innerText.includes('Do the first thing') && document.body.innerText.includes('Do the second thing') && !document.body.innerText.includes(${JSON.stringify(real.abilities.can[0])})`, 'the team copy is not read from the server');
  });
  add('u6:team:add-form', { forms: true, skipBottom: true }, async (c) => {
    await c.open('/team'); await c.click('Add staff member'); await must(c, `${dlgHas('Mobile number')}`, 'the add form did not open');
  });
  add('u6:team:add-errors', { forms: true, skipBottom: true }, async (c) => {
    await c.open('/team'); await c.click('Add staff member'); await dlgBtn(c, 'Add staff member');
    await must(c, `${dlgHas('Enter their name.')} && ${dlgHas('10 digit')}`, 'empty fields were not stopped');
  });
  add('u6:team:add-409', { forms: true, skipBottom: true }, async (c) => {
    c.mock('POST', /^\/staff$/, 409, { error: 'this phone number is already used in this account' });
    await c.open('/team'); await c.click('Add staff member'); await dlgFill(c, 'Name', 'U6 Walk Dup'); await dlgFill(c, 'Mobile number', '9000012345'); await dlgBtn(c, 'Add staff member');
    await must(c, `${dlgHas('already used in this account')}`, 'the duplicate phone refusal did not show');
  });
  add('u6:team:deactivate-confirm', { skipBottom: true }, async (c) => {
    const real = await realTeam(c);
    c.mock('GET', /^\/staff$/, 200, { staff: [LONG_STAFF(1)], abilities: real.abilities });
    await c.open('/team'); await c.click('Deactivate Venkata Satyanarayana Murthy Chittibabu Sri Venkateswara');
    await must(c, `${dlgHas('signed out at once')}`, 'the deactivate question did not show');
  });
  add('u6:team:error', { skipBottom: true }, async (c) => { c.mock('GET', /^\/staff$/, 500, { error: 'internal error' }); await c.open('/team'); await must(c, `document.body.innerText.includes('Try again')`, 'the team error did not show'); });
  add('u6:team:staff', {}, async (c) => { c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); await c.open('/team'); await must(c, `document.body.innerText.includes('Owner only')`, 'staff reached the team screen'); });
  add('u6:nav:owner-more', { only: (vp) => vp.w < 768, skipBottom: true }, async (c) => {
    await c.open('/home', { property: 'hostel' }); await c.click('More'); await c.sleep(250);
    await must(c, `[...document.querySelectorAll('.sheet a')].some((a) => a.textContent.trim() === 'Team') && [...document.querySelectorAll('.sheet a')].some((a) => a.textContent.trim() === 'Account')`, 'the More sheet lacks Team or Account');
  });
  add('u6:nav:staff-more', { only: (vp) => vp.w < 768, skipBottom: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    await c.open('/home', { property: 'hostel' }); await c.click('More'); await c.sleep(250);
    await must(c, `![...document.querySelectorAll('.sheet a')].some((a) => a.textContent.trim() === 'Team') && [...document.querySelectorAll('.sheet a')].some((a) => a.textContent.trim() === 'Account')`, 'staff see Team, or lack Account');
  });
  add('u6:nav:desktop', { only: (vp) => vp.w >= 768, skipBottom: true }, async (c) => {
    await c.open('/home', { property: 'hostel' });
    await must(c, `[...document.querySelectorAll('.side-link')].some((a) => a.textContent.trim() === 'Team') && [...document.querySelectorAll('.side-link')].some((a) => a.textContent.trim() === 'Account')`, 'the side navigation lacks Team or Account');
  });

  add('u6:account:owner', { zoom: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, OWNER_ME(true));
    await c.open('/account');
    await must(c, `['Your profile', 'Where rent is paid', 'Change password', 'Install the app', 'Help and about', 'Log out'].every((t) => document.body.innerText.includes(t)) && document.body.innerText.includes('+910000000099')`, 'the owner account screen lacks a section');
  });
  add('u6:account:set-password', { forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, OWNER_ME(false));
    await c.open('/account'); await must(c, `document.body.innerText.includes('Set a password') && !document.body.innerText.includes('Current password')`, 'a first password asks for a current one');
  });
  add('u6:account:staff', { forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME_PW(false));
    await c.open('/account'); await must(c, `document.body.innerText.includes('Your profile') && document.body.innerText.includes('Set a password') && !document.body.innerText.includes('Where rent is paid')`, 'staff see the owner parts, or lack a section');
  });
  add('u6:account:password-errors', { forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, OWNER_ME(true));
    await c.open('/account'); await c.fill('New password', 'short'); await c.fill('Repeat the new password', 'different'); await c.click('Change password');
    await must(c, `document.body.innerText.includes('Enter your current password.') && document.body.innerText.includes('Use at least 8 characters.') && document.body.innerText.includes('The two entries differ.')`, 'password errors did not show');
  });
  add('u6:account:wrong-current', { forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, OWNER_ME(true)); c.mock('POST', /\/auth\/set-password$/, 403, { error: 'current password is incorrect' });
    await c.open('/account'); await c.fill('Current password', 'not-right-1'); await c.fill('New password', 'a-new-password-1'); await c.fill('Repeat the new password', 'a-new-password-1');
    await c.click('Change password'); await must(c, `document.body.innerText.includes('current password is incorrect') && !!document.querySelector('.inline-error')`, 'the wrong current password message did not show');
  });
  add('u6:account:locked', { forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, OWNER_ME(true)); c.mock('POST', /\/auth\/set-password$/, 429, { error: 'too many attempts, try again in 15 minutes' });
    await c.open('/account'); await c.fill('Current password', 'not-right-1'); await c.fill('New password', 'a-new-password-1'); await c.fill('Repeat the new password', 'a-new-password-1');
    await c.click('Change password'); await must(c, `document.body.innerText.includes('too many attempts')`, 'the lockout message did not show');
  });
  add('u6:account:upi-error', { forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, OWNER_ME(true));
    await c.open('/account'); await c.fill('Default UPI id', 'not a upi id'); await c.click('Save UPI details');
    await must(c, `document.body.innerText.includes('Use the form name@bank')`, 'a bad UPI id was not stopped');
  });
  add('u6:account:install', {}, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, OWNER_ME(true));
    await c.open('/account'); await c.fireInstall(); await must(c, `[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Install app')`, 'the install button did not show');
  });

  if (withFlows) {
    const uClean = () => { try { execFileSync(process.execPath, [join(ROOT, '..', 'backend', 'dev', 'cleanup_walk.js')], { cwd: join(ROOT, '..', 'backend'), stdio: 'ignore' }); } catch { /* reported by the next state */ } };
    const uflow = (id, opts, fn) => add(id, { property: 'apartments', ...opts }, async (c) => { uClean(); try { await c.open('/rooms', { property: opts.property || 'apartments' }); await fn(c); } finally { uClean(); } });
    const uPhone = () => `90000${String(10000 + Math.floor(Math.random() * 9999))}`;
    const mkUnit = async (c, key, name, extra = {}) => {
      const st = await structureOf(c, key);
      const floor = st.buildings[0].floors[0];
      const body = key === 'hostel' ? { name, sharing_type: 'double', capacity: 2, base_rent_paise: 600000, ...extra } : { name, unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: 1500000, capacity: 2, ...extra };
      const r = await c.api('POST', `/floors/${floor.public_id}/rooms`, body);
      if (r.status !== 201) throw new Error(`could not create the unit: ${JSON.stringify(r.body)}`);
      return r.body;
    };
    const roomNow = async (c, key, id) => allRooms(await structureOf(c, key)).find((r) => r.public_id === id);
    const fillOtp = (c, code) => c.ev(`(() => { const boxes = [...document.querySelectorAll('.otp-box')]; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; ${JSON.stringify(code)}.split('').forEach((ch, i) => { set.call(boxes[i], ch); boxes[i].dispatchEvent(new Event('input', { bubbles: true })); }); return 1; })()`);

    uflow('flow:u6:unit', {}, async (c) => {
      const made = await mkUnit(c, 'apartments', 'U6 Walk Flat');
      const id = made.room.public_id;
      await c.open('/rooms', { property: 'apartments' });
      // edit
      await manageBtn(c, 'U6 Walk Flat'); await dlgBtn(c, 'Edit');
      await must(c, `location.pathname.endsWith('/edit') && [...document.querySelectorAll('input')].some((i) => i.value === 'U6 Walk Flat')`, 'the edit form did not open filled in');
      const rentLabel = await c.ev(`(() => { const l = [...document.querySelectorAll('label')].find((x) => /per month/.test(x.textContent)); return l ? l.textContent.trim().slice(0, 12) : ''; })()`);
      await c.fill(rentLabel, '17000'); await c.click('Save changes');
      await must(c, `location.pathname === '/rooms'`, 'saving the edit did not return to the list');
      if ((await roomNow(c, 'apartments', id)).base_rent_paise !== 1700000) throw new Error('the new rent was not saved');
      // inactive, then active
      await manageBtn(c, 'U6 Walk Flat'); await dlgBtn(c, 'Mark inactive'); await dlgBtn(c, 'Mark inactive');
      await must(c, `!!document.querySelector('.room-card.is-inactive')`, 'the unit did not show as inactive');
      if ((await roomNow(c, 'apartments', id)).status !== 'inactive') throw new Error('the unit is not inactive on the server');
      await c.open('/tenancies/new', { property: 'apartments' });
      if (await c.ev(`document.body.innerText.includes('U6 Walk Flat')`)) throw new Error('an inactive unit is offered when assigning a tenant');
      await c.open('/rooms', { property: 'apartments' });
      await manageBtn(c, 'U6 Walk Flat'); await dlgBtn(c, 'Mark active'); await dlgBtn(c, 'Mark active');
      await must(c, `!document.querySelector('.room-card.is-inactive')`, 'the unit did not come back');
      // delete a unit that never had a tenant
      const spare = await mkUnit(c, 'apartments', 'U6 Walk Gone');
      await c.open('/rooms', { property: 'apartments' });
      await manageBtn(c, 'U6 Walk Gone'); await dlgBtn(c, 'Delete'); await dlgBtn(c, 'Delete');
      await must(c, `!document.body.innerText.includes('U6 Walk Gone')`, 'the deleted unit is still listed');
      if (await roomNow(c, 'apartments', spare.room.public_id)) throw new Error('the unit still exists on the server');
      // delete a unit with history: refused with the reason, then Mark inactive instead
      const tenant = await c.api('POST', '/tenants', { name: 'T2 Walk U6 history', phone: uPhone() });
      const tenancy = await c.api('POST', '/tenancies', { due_day: 1, tenant_id: tenant.body.tenant.public_id, room_id: id, start_date: new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10) });
      if (tenancy.status !== 201) throw new Error(`no tenancy: ${JSON.stringify(tenancy.body)}`);
      await c.open('/rooms', { property: 'apartments' });
      await manageBtn(c, 'U6 Walk Flat'); await dlgBtn(c, 'Mark inactive'); await dlgBtn(c, 'Mark inactive');
      await must(c, `${dlgHas('open tenancy')}`, 'a unit with an open tenancy was hidden');
      await dlgBtn(c, 'Close');
      const ended = await c.api('POST', `/tenancies/${tenancy.body.tenancy.public_id}/end`, { end_date: new Date().toISOString().slice(0, 10) });
      if (ended.status !== 200) throw new Error(`could not end the tenancy: ${JSON.stringify(ended.body)}`);
      await c.open('/rooms', { property: 'apartments' });
      await manageBtn(c, 'U6 Walk Flat'); await dlgBtn(c, 'Delete'); await dlgBtn(c, 'Delete');
      await must(c, `${dlgHas('tenancy history and can not be deleted')} && ${dlgHas('Mark inactive instead')}`, 'the refused delete did not give the reason and the way out');
      await dlgBtn(c, 'Mark inactive instead');
      await must(c, `!!document.querySelector('.room-card.is-inactive')`, 'Mark inactive instead did not hide the unit');
    });

    uflow('flow:u6:beds', { property: 'hostel' }, async (c) => {
      const made = await mkUnit(c, 'hostel', 'U6 Walk Beds');
      const [bedA, bedB] = made.beds;
      const tenant = await c.api('POST', '/tenants', { name: 'T2 Walk U6 bed', phone: uPhone() });
      const tenancy = await c.api('POST', '/tenancies', { due_day: 1, tenant_id: tenant.body.tenant.public_id, bed_id: bedB.public_id, start_date: new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10) });
      if (tenancy.status !== 201) throw new Error(`no tenancy: ${JSON.stringify(tenancy.body)}`);
      await c.open('/rooms', { property: 'hostel' });
      await manageBtn(c, 'U6 Walk Beds'); await dlgBtn(c, 'Hold or release beds');
      await must(c, `document.querySelectorAll('.bedrow').length === 2`, 'the two beds are not listed');
      // the taken bed has no control
      await must(c, `[...document.querySelectorAll('.bedrow')].some((r) => r.textContent.includes('Taken') && !r.querySelector('button'))`, 'a taken bed offers a control');
      await dlgBtn(c, 'Hold bed A');
      await must(c, `[...document.querySelectorAll('.bedrow')].some((r) => r.textContent.includes('Held'))`, 'the bed did not show as held');
      const st = (await roomNow(c, 'hostel', made.room.public_id)).beds.find((b) => b.public_id === bedA.public_id).status;
      if (st !== 'reserved') throw new Error(`the bed is ${st} on the server`);
      await dlgBtn(c, 'Release bed A');
      await must(c, `![...document.querySelectorAll('.bedrow')].some((r) => r.textContent.includes('Held'))`, 'the bed did not come back to free');
      if ((await roomNow(c, 'hostel', made.room.public_id)).beds.find((b) => b.public_id === bedA.public_id).status !== 'vacant') throw new Error('the bed is not vacant on the server');
      await dlgBtn(c, 'Done');
    });

    uflow('flow:u6:team', { property: 'hostel', skipBottom: true }, async (c) => {
      const phone = uPhone();
      await c.open('/team', { property: 'hostel' });
      if (await c.ev(`document.body.innerText.includes('U6 Walk Staff')`)) throw new Error('leftover staff from an earlier walk');
      await c.click('Add staff member'); await dlgFill(c, 'Name', 'U6 Walk Staff'); await dlgFill(c, 'Mobile number', phone); await dlgBtn(c, 'Add staff member');
      await must(c, `!!document.querySelector('.staff-item') && document.body.innerText.includes('U6 Walk Staff') && document.body.innerText.includes('Active')`, 'the new staff member is not listed');
      // sign in as the staff member with the development code, in the real login screen
      await c.open('/login', { auth: false });
      await c.type('input[type=tel]', phone); await c.click('Send OTP');
      await c.until(`location.pathname.endsWith('/otp') && document.body.innerText.includes('Dev code:')`);
      const code = (await c.ev(`(document.querySelector('.dev-chip') || { textContent: '' }).textContent.replace(/\\D/g, '')`)) || '';
      if (code.length !== 6) throw new Error('no development code on the screen');
      await fillOtp(c, code); await c.click('Verify and continue');
      await must(c, `location.pathname === '/home'`, 'the staff member could not sign in');
      // limited navigation
      const wide = await c.ev(`window.innerWidth >= 768`);
      if (wide) {
        await must(c, `![...document.querySelectorAll('.side-link')].some((a) => ['Team', 'Activity'].includes(a.textContent.trim())) && [...document.querySelectorAll('.side-link')].some((a) => a.textContent.trim() === 'Account')`, 'the staff navigation is not limited');
      } else {
        await c.click('More'); await c.sleep(250);
        await must(c, `![...document.querySelectorAll('.sheet a')].some((a) => a.textContent.trim() === 'Team') && [...document.querySelectorAll('.sheet a')].some((a) => a.textContent.trim() === 'Account')`, 'the staff More sheet is not limited');
        await c.click('Close');
      }
      const staffToken = await c.ev(`localStorage.getItem('crawlup_token')`);
      await c.open('/team', { as: staffToken });
      await must(c, `document.body.innerText.includes('Owner only')`, 'staff reached the team screen');
      const team = await c.api('GET', '/staff');
      // the real API refuses the staff token on /staff
      const refused = await c.ev(`fetch('/api/v1/staff', { headers: { Authorization: 'Bearer ${staffToken}' } }).then((r) => r.status)`);
      if (refused !== 403) throw new Error(`/staff answered staff with ${refused}`);
      void team;
      // staff set, then change, a password on the Account screen
      await c.open('/account', { as: staffToken });
      await must(c, `document.body.innerText.includes('Set a password') && !document.body.innerText.includes('Where rent is paid')`, 'the staff account screen is wrong');
      await c.fill('New password', 'walk-pass-one-1'); await c.fill('Repeat the new password', 'walk-pass-one-1'); await c.click('Save password');
      await must(c, `document.body.innerText.includes('Password saved')`, 'setting the password did not work');
      await must(c, `document.body.innerText.includes('Change password') && document.body.innerText.includes('Current password')`, 'the screen did not switch to Change password');
      await c.fill('Current password', 'wrong-current-1'); await c.fill('New password', 'walk-pass-two-2'); await c.fill('Repeat the new password', 'walk-pass-two-2'); await c.click('Change password');
      await must(c, `document.body.innerText.includes('current password is incorrect')`, 'a wrong current password was not refused in words');
      await c.fill('Current password', 'walk-pass-one-1'); await c.click('Change password');
      await must(c, `document.body.innerText.includes('Password changed')`, 'changing the password did not work');
      const newToken = await c.ev(`localStorage.getItem('crawlup_token')`);
      if (!newToken || newToken === staffToken) throw new Error('the new token was not kept after the password change');
      const stillIn = await c.ev(`fetch('/api/v1/auth/me', { headers: { Authorization: 'Bearer ${newToken}' } }).then((r) => r.status)`);
      if (stillIn !== 200) throw new Error(`the new token answers ${stillIn}`);
      // the owner deactivates the staff member: the staff token stops working at once
      await c.open('/team', { property: 'hostel' });
      await c.click('Deactivate U6 Walk Staff'); await dlgBtn(c, 'Deactivate');
      await must(c, `document.body.innerText.includes('Inactive') && !!document.querySelector('button[aria-label="Reactivate U6 Walk Staff"]')`, 'the staff member did not show as inactive');
      const after = await c.ev(`fetch('/api/v1/auth/me', { headers: { Authorization: 'Bearer ${newToken}' } }).then((r) => r.status)`);
      if (after !== 401) throw new Error(`a deactivated staff token still answers ${after}`);
      await c.click('Reactivate U6 Walk Staff'); await dlgBtn(c, 'Reactivate');
      await must(c, `!!document.querySelector('button[aria-label="Deactivate U6 Walk Staff"]')`, 'reactivating did not work');
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Brick D1: the rate card, smart Add room, smart Assign
  // ---------------------------------------------------------------------------------------------
  const CARD_CONFIG = { deposit_mode: 'months', deposit_months: 2, deposit_fixed_paise: null, due_day_default: 5, late_fee_enabled: true, late_fee_paise_per_day: 5000, late_fee_grace_days: 5 };
  const CARD_SHARING = { applicable: true, sharing_rents: [{ sharing_type: 'single', beds: 1, rent_paise: 1400000 }, { sharing_type: 'double', beds: 2, rent_paise: 900000 }, { sharing_type: 'triple', beds: 3, rent_paise: 750000 }, { sharing_type: 'four', beds: 4, rent_paise: 600000 }] };
  const CARD_EXTRAS = { recurring_charges: [
    { public_id: uuidN(701), name: 'Food or mess with a very long name that must wrap on a small screen', amount_paise: 250000, basis: 'per_bed', prorate: true, active: true },
    { public_id: uuidN(702), name: 'Maintenance', amount_paise: 50000, basis: 'per_bed', prorate: false, active: true },
    { public_id: uuidN(703), name: 'Parking', amount_paise: 100000, basis: 'per_unit', prorate: true, active: true },
  ] };
  const warm = (c, key) => c.open('/home', { property: key });
  const mockCard = async (c, key, { config = CARD_CONFIG, sharing = CARD_SHARING, extras = CARD_EXTRAS } = {}) => {
    await warm(c, key);
    const real = (await c.api('GET', `/properties/${c.ids[key]}/config`)).body;
    c.mock('GET', /\/properties\/[^/]+\/config$/, 200, { ...real, config: { ...real.config, ...config } });
    c.mock('GET', /\/sharing-rents$/, 200, sharing);
    c.mock('GET', /\/recurring-charges$/, 200, extras);
  };
  const cardUrl = '/properties/settings?tab=rate-card';
  const cardHas = (...texts) => texts.map((t) => `document.body.innerText.includes(${JSON.stringify(t)})`).join(' && ');
  // Like must(), but says which of the texts is missing.
  const has = (t) => `document.body.innerText.toLowerCase().includes(${JSON.stringify(t.toLowerCase())})`;
  const mustTexts = async (c, texts, message) => { if (!(await c.until(texts.map(has).join(' && '), 8000))) { const missing = []; for (const t of texts) if (!(await c.ev(has(t)))) missing.push(t); throw new Error(`${message}: missing ${JSON.stringify(missing)}`); } };

  add('d1:ratecard:empty-owner', { property: 'hostel', forms: true, zoom: true }, async (c) => {
    await c.open(cardUrl, { property: 'hostel' });
    await must(c, cardHas('These fill new rooms and tenants. You can change any value when you add one.', 'Rent by sharing type', 'Deposit', 'Rent due day', 'Late fee', 'Save rate card', 'Not set'), 'the empty rate card lacks a section');
    const sharedPrefill = await c.ev(`[...document.querySelectorAll('.rc-row input')].some((i) => i.value !== '')`);
    if (sharedPrefill) throw new Error('an empty rate card shows a value that nobody set');
  });
  add('d1:ratecard:filled-owner', { property: 'hostel', forms: true, zoom: true }, async (c) => {
    await mockCard(c, 'hostel');
    await c.open(cardUrl, { property: 'hostel' });
    await must(c, cardHas('Food or mess', 'Maintenance', 'Add a monthly charge', 'Save rate card') + ` && [...document.querySelectorAll('.rc-row input')].map((i) => i.value).join() === '14000,9000,7500,6000'`, 'the filled rate card did not show its values');
  });
  add('d1:ratecard:filled-staff', { property: 'hostel', forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); await mockCard(c, 'hostel');
    await c.open(cardUrl, { property: 'hostel' });
    await must(c, cardHas('Only the owner can change the rate card.', 'Food or mess') + ` && ![...document.querySelectorAll('button')].some((b) => ['Save rate card', 'Add a monthly charge'].includes(b.textContent.trim())) && [...document.querySelectorAll('.rc-main input')].every((i) => i.disabled)`, 'staff can change the rate card');
  });
  add('d1:ratecard:apartments', { property: 'apartments', forms: true }, async (c) => {
    await mockCard(c, 'apartments', { sharing: { applicable: false, sharing_rents: [] } });
    await c.open(cardUrl, { property: 'apartments' });
    await must(c, cardHas('Deposit', 'Late fee') + ` && !document.body.innerText.includes('Rent by sharing type') && document.body.innerText.includes('Preview a new tenant')`, 'an apartment rate card shows sharing rents, or lacks its preview');
  });
  add('d1:ratecard:errors', { property: 'hostel', forms: true }, async (c) => {
    await c.open(cardUrl, { property: 'hostel' });
    await c.click('Months of rent'); await c.fill('Suggested due day', '31'); await c.fill('Rent per bed, single', 'abc');
    await c.click('Save rate card');
    await must(c, cardHas('Enter 1 to 24 months.', 'Pick a day from 1 to 28', 'Enter the rent in rupees'), 'the rate card errors did not show');
  });
  add('d1:ratecard:save-error', { property: 'hostel', forms: true }, async (c) => {
    await mockCard(c, 'hostel');
    c.mock('PUT', /\/sharing-rents$/, 400, { error: 'rent by sharing type is only for PG and hostel properties' });
    await c.open(cardUrl, { property: 'hostel' }); await c.click('Save rate card');
    await must(c, cardHas('only for PG and hostel properties'), 'a refused save did not show its reason');
  });
  add('d1:ratecard:extra-dialog', { property: 'hostel', forms: true, skipBottom: true }, async (c) => {
    await mockCard(c, 'hostel'); await c.open(cardUrl, { property: 'hostel' }); await c.click('Add a monthly charge');
    await must(c, `${dlgHas('Per bed')} && ${dlgHas('Per unit')} && ${dlgHas('Charge part months by the day')}`, 'the extra dialog lacks a field');
    await dlgBtn(c, 'Add charge'); await must(c, `${dlgHas('Give the charge a name')} && ${dlgHas('Enter the amount')}`, 'an empty extra was not stopped');
  });
  add('d1:ratecard:extra-409', { property: 'hostel', forms: true, skipBottom: true }, async (c) => {
    await mockCard(c, 'hostel'); c.mock('POST', /\/recurring-charges$/, 409, { error: 'a property can have at most 20 monthly extras' });
    await c.open(cardUrl, { property: 'hostel' }); await c.click('Add a monthly charge'); await dlgFill(c, 'Name', 'Water'); await dlgFill(c, 'Amount per month', '100'); await dlgBtn(c, 'Add charge');
    await must(c, `${dlgHas('at most 20 monthly extras')}`, 'the refusal did not show');
  });
  add('d1:ratecard:remove-confirm', { property: 'hostel', skipBottom: true }, async (c) => {
    await mockCard(c, 'hostel'); await c.open(cardUrl, { property: 'hostel' }); await c.click('Remove Maintenance');
    await must(c, `${dlgHas('Tenants who already have it keep it')}`, 'the remove question lacks its words');
  });
  add('d1:ratecard:preview', { property: 'hostel', forms: true }, async (c) => {
    await mockCard(c, 'hostel'); await c.open(cardUrl, { property: 'hostel' });
    if (await c.ev(`window.innerWidth >= 1024`)) {
      await must(c, `!!document.querySelector('.rc-aside .rc-preview') && document.querySelector('.rc-aside').innerText.includes('A, B, C') && document.querySelector('.rc-aside').innerText.includes('₹7,500') && document.querySelector('.rc-aside').innerText.includes('₹15,000')`, 'the desktop preview lacks the beds, the rent or the deposit');
    } else {
      await c.clickSel('.rc-preview-mobile summary'); await c.sleep(150);
      await must(c, `document.querySelector('.rc-preview-mobile').innerText.includes('A, B, C') && document.querySelector('.rc-preview-mobile').innerText.includes('₹7,500')`, 'the preview did not open');
    }
  });
  add('d1:ratecard:tab-link', { property: 'hostel' }, async (c) => {
    await c.open('/properties/settings', { property: 'hostel' }); await c.click('Rate card');
    await must(c, `location.search === '?tab=rate-card' && document.body.innerText.includes('Save rate card')`, 'the Rate card tab did not open');
    await c.click('Settings'); await must(c, `!location.search && document.body.innerText.includes('Property details')`, 'the Settings tab did not come back');
  });

  const sharingChip = (c, label) => c.ev(`(() => { const b = [...document.querySelectorAll('.chip')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return 'not found'; b.click(); return 'ok'; })()`);
  add('d1:addroom:smart-filled', { property: 'hostel', forms: true, zoom: true }, async (c) => {
    await warm(c, 'hostel');
    c.mock('GET', /\/sharing-rents$/, 200, CARD_SHARING); c.mock('GET', /\/recurring-charges$/, 200, CARD_EXTRAS);
    const real = (await c.api('GET', `/properties/${c.ids.hostel}/config`)).body; c.mock('GET', /\/properties\/[^/]+\/config$/, 200, { ...real, config: { ...real.config, ...CARD_CONFIG } });
    await c.open('/rooms/add', { property: 'hostel' }); await sharingChip(c, 'Triple (3)'); await c.sleep(200);
    await mustTexts(c, ['Triple sharing creates 3 beds.', 'From your rate card', 'Override rent for this room', 'Filled from your rate card', 'A, B, C'], 'the smart room form did not fill from the card');
    await must(c, `[...document.querySelectorAll('input')].some((i) => i.value === '7500' && i.disabled)`, 'the rent is not filled in and locked');
    const order = await c.ev(`(() => { const t = document.body.innerText; return t.indexOf('Sharing type') < t.indexOf('Room name'); })()`);
    if (!order) throw new Error('the sharing type does not come first');
    await must(c, cardHas('₹15,000', 'Day 5', '₹3,000'), 'the deposit, the due day or the extras are not shown');
  });
  add('d1:addroom:smart-override', { property: 'hostel', forms: true }, async (c) => {
    c.mock('GET', /\/sharing-rents$/, 200, CARD_SHARING); c.mock('GET', /\/recurring-charges$/, 200, CARD_EXTRAS);
    await c.open('/rooms/add', { property: 'hostel' }); await sharingChip(c, 'Double (2)'); await c.sleep(150);
    await clickSwitch(c, 'Override rent for this room'); await c.sleep(150);
    await must(c, `[...document.querySelectorAll('input')].some((i) => i.value === '9000' && !i.disabled)`, 'overriding did not unlock the rent');
    await c.fill('Rent per bed', '9500');
    await must(c, `!document.body.innerText.includes('Filled from your rate card')`, 'the card note stays while overriding');
  });
  add('d1:addroom:smart-missing', { property: 'hostel', forms: true }, async (c) => {
    c.mock('GET', /\/sharing-rents$/, 200, { applicable: true, sharing_rents: [] }); c.mock('GET', /\/recurring-charges$/, 200, { recurring_charges: [] });
    await c.open('/rooms/add', { property: 'hostel' }); await sharingChip(c, 'Triple (3)'); await c.sleep(200);
    await mustTexts(c, ['No rent is set for triple sharing yet.', 'Open the Rate card'], 'a missing rate did not prompt for the rate card');
    await must(c, `!!document.querySelector('a[href*="tab=rate-card"]')`, 'the prompt has no link to the Rate card');
    const locked = await c.ev(`document.querySelector('input[placeholder="9000"]').disabled`);
    if (locked) throw new Error('the rent is locked although the card has none');
    await c.type('input[placeholder="9000"]', '7000'); await c.click('Save room');
  });
  add('d1:addroom:smart-missing-staff', { property: 'hostel', forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); c.mock('GET', /\/sharing-rents$/, 200, { applicable: true, sharing_rents: [] }); c.mock('GET', /\/recurring-charges$/, 200, { recurring_charges: [] });
    await c.open('/rooms/add', { property: 'hostel' }); await sharingChip(c, 'Triple (3)'); await c.sleep(200);
    await must(c, cardHas('The owner can set it once in the Rate card.') + ` && !document.querySelector('a[href*="tab=rate-card"]')`, 'staff are sent to a screen they cannot change');
  });
  add('d1:addroom:apartments-unchanged', { property: 'apartments', forms: true }, async (c) => {
    await c.open('/rooms/add', { property: 'apartments' });
    await must(c, `!document.body.innerText.includes('From your rate card') && !document.body.innerText.includes('Override rent for this room')`, 'an apartment form shows the PG rate card');
  });

  const bedOf = async (c, key) => {
    await warm(c, key);
    const st = await structureOf(c, key);
    const room = allRooms(st).find((r) => r.rent_basis === 'per_bed' && r.beds.some((b) => b.status === 'vacant'));
    return room.beds.find((b) => b.status === 'vacant').public_id;
  };
  const DEFAULTS = { rent_paise: 900000, deposit_expected_paise: 1800000, due_day: 5, extras: [{ name: 'Food or mess', amount_paise: 250000, prorate: true }, { name: 'Maintenance', amount_paise: 50000, prorate: false }], late_fee: { enabled: true, paise_per_day: 5000, grace_days: 5 } };
  add('d1:assign:smart', { property: 'hostel', forms: true, zoom: true }, async (c) => {
    const bed = await bedOf(c, 'hostel');
    c.mock('GET', /\/tenancy-defaults$/, 200, DEFAULTS);
    await c.open(`/tenancies/new?bed=${bed}`, { property: 'hostel' });
    await must(c, cardHas('From your rate card', 'Food or mess', 'Maintenance', 'Deposit (one time)', 'Due now, with the deposit', 'From next month it is', 'every month, due on day 5')
      + ` && [...document.querySelectorAll('input')].some((i) => i.value === '18000') && [...document.querySelectorAll('input')].some((i) => i.value === '5')`, 'the smart assign form did not fill from the card');
  });
  add('d1:assign:edit-filled', { property: 'hostel', forms: true }, async (c) => {
    const bed = await bedOf(c, 'hostel');
    c.mock('GET', /\/tenancy-defaults$/, 200, DEFAULTS);
    await c.open(`/tenancies/new?bed=${bed}`, { property: 'hostel' }); await c.sleep(300);
    await c.fill('Rent is due on day', '12'); await c.fill('Deposit expected', '10000');
    await must(c, cardHas('due on day 12') + ` && document.body.innerText.includes('₹10,000')`, 'the preview did not follow the edited day and deposit');
    await c.click('Remove this extra'); await c.sleep(150);
    await must(c, `document.querySelectorAll('.extra-box').length === 1`, 'an extra from the card can not be removed');
  });
  add('d1:assign:nothing-set', { property: 'hostel', forms: true }, async (c) => {
    const bed = await bedOf(c, 'hostel');
    await c.open(`/tenancies/new?bed=${bed}`, { property: 'hostel' }); await c.sleep(300);
    await must(c, cardHas('No deposit rule is set in your rate card', 'Pick the day of the month this tenant pays') + ` && !document.body.innerText.includes('From your rate card') && !![...document.querySelectorAll('label')].find((l) => l.textContent.startsWith('Rent is due on day')) && document.getElementById([...document.querySelectorAll('label')].find((l) => l.textContent.startsWith('Rent is due on day')).htmlFor).value === ''`, 'something was filled in that the owner never set');
    await c.click('Assign the unit');
    await must(c, cardHas('Pick the tenant.', 'Pick a day from 1 to 28.'), 'a missing due day was not stopped');
  });
  add('d1:assign:removed-all', { property: 'hostel', forms: true }, async (c) => {
    const bed = await bedOf(c, 'hostel');
    c.mock('GET', /\/tenancy-defaults$/, 200, DEFAULTS);
    await c.open(`/tenancies/new?bed=${bed}`, { property: 'hostel' }); await c.sleep(300);
    await c.click('Remove this extra'); await c.sleep(100); await c.click('Remove this extra'); await c.sleep(150);
    await must(c, cardHas('You removed the monthly charges of your rate card for this tenant.'), 'the removed state did not show');
  });

  // ---------------------------------------------------------------------------------------------
  // Brick E1: utilities and bills
  // ---------------------------------------------------------------------------------------------
  const utilUrl = '/properties/settings?tab=utilities';
  const U_PROP = { public_id: uuidN(1), name: 'Stress property', type: 'pg' };
  const uAcct = (n, over = {}) => ({ public_id: uuidN(900 + n), utility_type: 'electricity', label: null, room: null, charge_method: 'off', arrival: null, rate_paise: null, meter_scope: null, fixed_paise: null, fixed_basis: null, split_rule: 'equal', consumer_no: null, biller_name: null, pay_url: null, require_photo: false, active: true, arrival_status: null, last_reading: null, ...over });
  const U_ACCOUNTS = [
    uAcct(1, { utility_type: 'electricity', charge_method: 'submeter', rate_paise: 850, meter_scope: 'room', split_rule: 'equal', require_photo: true }),
    uAcct(2, { utility_type: 'electricity', charge_method: 'submeter', rate_paise: 850, meter_scope: 'room', split_rule: 'equal', require_photo: true, room: { public_id: uuidN(951), name: '101' }, last_reading: { period_ym: '2026-10', curr_reading: 1200 } }),
    uAcct(3, { utility_type: 'electricity', charge_method: 'submeter', rate_paise: 850, meter_scope: 'room', split_rule: 'equal', require_photo: true, room: { public_id: uuidN(952), name: 'Room with a very long name that must wrap on a small screen' } }),
    uAcct(4, { utility_type: 'water', charge_method: 'fixed', fixed_paise: 30000, fixed_basis: 'per_bed' }),
    uAcct(5, { utility_type: 'gas', charge_method: 'govt', arrival: 'email', consumer_no: 'GAS 12345678901234567890', biller_name: 'A very long name of the gas board of the state', meter_scope: 'property', split_rule: 'by_head' }),
    uAcct(6, { utility_type: 'other', label: 'Internet with a very long name that must wrap', charge_method: 'off' }),
  ];
  const mockUtil = (c, accounts = U_ACCOUNTS) => c.mock('GET', /\/properties\/[^/]+\/utilities$/, 200, { property: U_PROP, utility_accounts: accounts });

  add('e1:utilities:empty-owner', { property: 'hostel', forms: true, zoom: true }, async (c) => {
    mockUtil(c, []);
    await c.open(utilUrl, { property: 'hostel' });
    await mustTexts(c, ['Choose how each bill is charged and how it arrives.', 'Nothing is charged to a tenant until you approve a bill.', 'Electricity', 'Water', 'Gas', 'Other', 'Submeter', 'Fixed', 'Govt bill'], 'the empty Utilities tab lacks a word');
    await must(c, `document.querySelectorAll('.util-card').length === 4 && [...document.querySelectorAll('.util-card')].every((x) => x.querySelector('.util-methods [aria-pressed="true"]').textContent.trim() === 'Off')`, 'a utility starts with a method nobody chose');
  });
  add('e1:utilities:configured', { property: 'hostel', forms: true, zoom: true }, async (c) => {
    mockUtil(c); await c.open(utilUrl, { property: 'hostel' });
    await mustTexts(c, ['Meters', 'Room 101', 'Last reading 1200 in 2026-10', 'No reading yet', 'Add meter', 'Make this month', 'Forward email', 'Auto fetch (BBPS)', 'Needs setup', 'Pay on the official site', 'This app never takes the payment', 'A vacant bed carries no share'], 'the configured Utilities tab lacks a word');
    await must(c, `document.querySelectorAll('.util-card').length === 4`, 'there is not one card for each utility');
  });
  add('e1:utilities:staff', { property: 'hostel', forms: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); mockUtil(c); await c.open(utilUrl, { property: 'hostel' });
    await must(c, `${has('Only the owner can change how bills are charged.')} && ![...document.querySelectorAll('button')].some((b) => /^Save /.test(b.textContent.trim()) || b.textContent.trim() === 'Remove') && [...document.querySelectorAll('.util-methods button')].every((b) => b.disabled)`, 'staff can change how bills are charged');
  });
  add('e1:utilities:errors', { property: 'hostel', forms: true }, async (c) => {
    mockUtil(c, []); c.mock('PATCH', /\/utilities$/, 500, { error: 'the guard saves nothing here' }); await c.open(utilUrl, { property: 'hostel' });
    await c.click('Submeter'); await c.click('Save electricity');
    await mustTexts(c, ['Enter the rate.', 'Pick where the meter is.', 'Pick how the bill is shared.'], 'a submeter with nothing chosen was not stopped');
    await c.click('Govt bill'); await c.click('Save electricity');
    await mustTexts(c, ['Pick how the bill arrives.', 'Pick how the bill is shared.'], 'a govt bill with nothing chosen was not stopped');
    await c.click('Fixed'); await c.click('Save electricity');
    await mustTexts(c, ['Enter the amount.', 'Pick who pays it.'], 'a fixed charge with nothing chosen was not stopped');
  });
  add('e1:utilities:govt-consumer', { property: 'hostel', forms: true }, async (c) => {
    mockUtil(c, []); c.mock('PATCH', /\/utilities$/, 500, { error: 'the guard saves nothing here' }); await c.open(utilUrl, { property: 'hostel' });
    await c.click('Govt bill'); await c.click('Forward email'); await c.click('Save electricity');
    await mustTexts(c, ['Enter the consumer number on the bill.', 'Needs setup'], 'an email bill without a consumer number was not stopped');
  });
  add('e1:utilities:save-409', { property: 'hostel', forms: true }, async (c) => {
    mockUtil(c, []); c.mock('PATCH', /\/properties\/[^/]+\/utilities$/, 409, { error: 'there is already electricity for this property' });
    await c.open(utilUrl, { property: 'hostel' });
    await c.click('Fixed'); await c.fill('Amount every month', '2500'); await c.fill('Who pays it', 'per_bed'); await c.click('Save electricity');
    await mustTexts(c, ['there is already electricity for this property'], 'a refused save did not show its reason');
  });
  add('e1:utilities:remove-meter', { property: 'hostel', skipBottom: true }, async (c) => {
    mockUtil(c); await c.open(utilUrl, { property: 'hostel' }); await c.click('Remove the meter of room 101');
    await must(c, `${dlgHas('Its readings and bills stay in your records.')}`, 'the remove question lacks its words');
  });
  add('e1:tab-link', { property: 'hostel' }, async (c) => {
    mockUtil(c, []); await c.open('/properties/settings', { property: 'hostel' }); await c.click('Utilities');
    await must(c, `location.search === '?tab=utilities' && document.body.innerText.includes('Choose how each bill is charged')`, 'the Utilities tab did not open');
  });

  const bill = (n, over = {}) => ({
    public_id: uuidN(800 + n), status: 'to_review', source: 'submeter', period_ym: '2026-11', amount_paise: 120000, due_date: null, units: 150, consumer_no: null, has_file: true, reject_reason: null, distributed_at: null, created_at: '2026-11-20T10:00:00.000Z',
    property: U_PROP, utility_account: { public_id: uuidN(901), utility_type: 'electricity', label: null, charge_method: 'submeter', split_rule: 'equal', biller_name: null }, room: { public_id: uuidN(951), name: '101' },
    reading: { prev_reading: 1200, curr_reading: 1350, rate_paise: 800, note: null, has_photo: true }, ...over,
  });
  const BILLS = [
    bill(1),
    bill(2, { source: 'manual', amount_paise: 845050, room: null, reading: null, units: 410, due_date: '2026-12-05', consumer_no: 'GAS 12345678901234567890', has_file: true, utility_account: { public_id: uuidN(905), utility_type: 'gas', label: null, charge_method: 'govt', split_rule: 'by_head', biller_name: 'A very long name of the gas board of the state' } }),
    bill(3, { source: 'fixed', amount_paise: 90000, units: null, reading: null, has_file: false, room: null, utility_account: { public_id: uuidN(904), utility_type: 'water', label: null, charge_method: 'fixed', split_rule: 'equal', biller_name: null } }),
  ];
  const SHARES = { shares: [
    { tenancy_id: uuidN(601), tenant_name: 'Venkata Subrahmanyeswara Rao Kondapalli', unit_label: 'Room 101 / Bed A', heads: 1, amount_paise: 40000 },
    { tenancy_id: uuidN(602), tenant_name: 'Asha', unit_label: 'Room 101 / Bed B', heads: 2, amount_paise: 40000 },
    { tenancy_id: uuidN(603), tenant_name: 'Ravi', unit_label: 'Room 101 / Bed C', heads: 1, amount_paise: 40000 },
  ], note: null, bill_amount_paise: 120000, total_paise: 120000 };
  const mockBills = (c, list = BILLS, count = list.length) => {
    c.mock('GET', /^\/utility-bills$/, 200, { bills: list, next_cursor: null });
    c.mock('GET', /^\/utility-bills\/count$/, 200, { count });
    for (const b of list) {
      c.mock('GET', new RegExp(`^/utility-bills/${b.public_id}$`), 200, { bill: b });
      c.mock('GET', new RegExp(`^/utility-bills/${b.public_id}/shares$`), 200, SHARES);
    }
  };

  add('e1:bills:inbox', { property: 'hostel', zoom: true }, async (c) => {
    mockBills(c); await c.open('/bills', { property: 'hostel' });
    await mustTexts(c, ['Bills', 'To review', 'Added', 'Rejected', 'Electricity, Nov 2026', 'Gas, Nov 2026', '₹1,200', '₹8,450.50', 'Meter reading', 'Typed in', 'Fixed'], 'the inbox lacks a bill or a word');
    await must(c, `!!document.querySelector('button[aria-label="Type in a bill"]')`, 'the inbox has no Type in a bill button');
    if (await c.ev(`window.innerWidth >= 1024`)) await mustTexts(c, ['Who pays what', 'Add to tenants'], 'the desktop inbox shows no bill beside the list');
    else await must(c, `!document.body.innerText.includes('Who pays what')`, 'a phone shows the list and the bill together');
  });
  add('e1:bills:empty', { property: 'hostel' }, async (c) => {
    mockBills(c, []); await c.open('/bills', { property: 'hostel' });
    await mustTexts(c, ['Nothing to review', 'wait here until you add them to the tenants'], 'the empty inbox lacks its words');
  });
  add('e1:bills:error', { property: 'hostel' }, async (c) => {
    c.mock('GET', /^\/utility-bills$/, 500, { error: 'boom' }); c.mock('GET', /^\/utility-bills\/count$/, 200, { count: 0 });
    await c.open('/bills', { property: 'hostel' }); await mustTexts(c, ['Something went wrong', 'Try again'], 'the inbox error did not show');
  });
  add('e1:bills:detail', { property: 'hostel', forms: true, zoom: true }, async (c) => {
    mockBills(c); await c.open(`/bills/${BILLS[0].public_id}`, { property: 'hostel' });
    await mustTexts(c, ['Electricity, Nov 2026', 'To review', '₹1,200', 'Meter reading', '1200 to 1350, 150 units', 'Who pays what', 'Venkata Subrahmanyeswara Rao Kondapalli', 'Room 101 / Bed B, 2 people', 'Total to tenants', 'Add to tenants', 'Reject this bill', 'Change amounts', 'View the meter photo', 'Nothing is charged before you tap this.'], 'the bill detail lacks a word');
    await must(c, `!document.body.innerText.includes('Change the bill')`, 'a meter bill can be changed by hand');
  });
  add('e1:bills:detail-govt', { property: 'hostel', forms: true }, async (c) => {
    mockBills(c); await c.open(`/bills/${BILLS[1].public_id}`, { property: 'hostel' });
    await mustTexts(c, ['Gas, Nov 2026', 'Typed in', 'Pay the board by', 'Consumer number', 'Pay the board on its site', 'This app never takes the payment', 'Change the bill', 'View the bill'], 'the govt bill detail lacks a word');
  });
  add('e1:bills:edit-shares', { property: 'hostel', forms: true }, async (c) => {
    mockBills(c); await c.open(`/bills/${BILLS[0].public_id}`, { property: 'hostel' }); await c.click('Change amounts');
    await must(c, `document.querySelectorAll('.bill-share-edit input').length === 3 && ${has('Use the split')}`, 'the amounts are not editable');
    const setFirst = (v) => c.ev(`(() => { const i = document.querySelector('.bill-share-edit input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await setFirst('500');
    await mustTexts(c, ['The bill is ₹1,200. You are adding ₹1,300', 'That is allowed.'], 'a changed total was not explained');
    await setFirst('abc');
    await must(c, `${has('Enter the amount in rupees')} && [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add to tenants').disabled`, 'a bad amount did not stop the add');
  });
  add('e1:bills:no-tenants', { property: 'hostel' }, async (c) => {
    c.mock('GET', new RegExp(`^/utility-bills/${BILLS[0].public_id}/shares$`), 200, { shares: [], note: null, bill_amount_paise: 120000, total_paise: 0 }); mockBills(c);
    await c.open(`/bills/${BILLS[0].public_id}`, { property: 'hostel' });
    await mustTexts(c, ['Nobody is living there to charge.', 'the owner pays this bill', 'Reject this bill'], 'a bill with nobody to charge lacks its words');
    await must(c, `![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Add to tenants')`, 'a bill with nobody to charge can be added');
  });
  add('e1:bills:distribute-409', { property: 'hostel', skipBottom: true }, async (c) => {
    mockBills(c); c.mock('POST', /\/distribute$/, 409, { error: 'a tenancy of this bill has ended: open the bill again' });
    await c.open(`/bills/${BILLS[0].public_id}`, { property: 'hostel' }); await c.click('Add to tenants'); await must(c, dlgHas('Add ₹1,200 to 3 tenants?'), 'the add question lacks the total'); await dlgBtn(c, 'Add to tenants');
    await must(c, dlgHas('a tenancy of this bill has ended'), 'the refusal did not show');
  });
  const DONE = bill(4, { status: 'distributed', distributed_at: '2026-11-21T10:00:00.000Z' });
  add('e1:bills:distributed-owner', { property: 'hostel' }, async (c) => {
    mockBills(c, [DONE]); await c.open(`/bills/${DONE.public_id}`, { property: 'hostel' });
    await mustTexts(c, ['Added to tenants', 'Undo this bill', 'The tenants can see their share on their rent.'], 'the added bill lacks a word');
  });
  add('e1:bills:distributed-staff', { property: 'hostel' }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); mockBills(c, [DONE]); await c.open(`/bills/${DONE.public_id}`, { property: 'hostel' });
    await must(c, `${has('Only the owner can undo a bill.')} && !${has('Undo this bill')}`, 'staff can undo a bill');
  });
  add('e1:bills:reverse', { property: 'hostel', skipBottom: true }, async (c) => {
    mockBills(c, [DONE]); c.mock('POST', /\/reverse$/, 409, { error: 'the charge of Asha is already paid (Rs 200.00), so this bill can not be undone' });
    await c.open(`/bills/${DONE.public_id}`, { property: 'hostel' }); await c.click('Undo this bill');
    await must(c, dlgHas('Why'), 'the undo question lacks a reason field');
    await dlgBtn(c, 'Undo bill'); await must(c, dlgHas('Write at least 3 letters.'), 'an empty reason was not stopped');
    await dlgFill(c, 'Why', 'Wrong meter'); await dlgBtn(c, 'Undo bill');
    await must(c, dlgHas('is already paid (Rs 200.00)'), 'the refusal did not show');
  });
  add('e1:bills:reject', { property: 'hostel', skipBottom: true }, async (c) => {
    mockBills(c); await c.open(`/bills/${BILLS[0].public_id}`, { property: 'hostel' }); await c.click('Reject this bill');
    await must(c, `${dlgHas('Why (optional)')} && ${dlgHas('Reject bill')}`, 'the reject question lacks its words');
  });
  add('e1:bills:rejected', { property: 'hostel' }, async (c) => {
    const rej = bill(5, { status: 'rejected', reject_reason: 'This is last month bill, sent twice by mistake from the board portal' });
    mockBills(c, [rej]); await c.open(`/bills/${rej.public_id}`, { property: 'hostel' });
    await mustTexts(c, ['Rejected', 'Why it was rejected', 'sent twice by mistake'], 'the rejected bill lacks its reason');
  });
  add('e1:bills:add-dialog', { property: 'hostel', skipBottom: true }, async (c) => {
    mockBills(c, []); mockUtil(c, U_ACCOUNTS); await c.open('/bills', { property: 'hostel' }); await c.click('Type in a bill');
    await must(c, `${dlgHas('Which bill')} && ${dlgHas('Amount on the bill')} && ${dlgHas('Photo or PDF of the bill')} && ${dlgHas('Add to review')}`, 'the type-in dialog lacks a field');
    await dlgBtn(c, 'Add to review'); await must(c, `${dlgHas('Pick which bill this is.')} && ${dlgHas('Enter the amount.')}`, 'an empty bill was not stopped');
  });
  add('e1:bills:add-no-govt', { property: 'hostel', skipBottom: true }, async (c) => {
    mockBills(c, []); mockUtil(c, [U_ACCOUNTS[3]]); await c.open('/bills', { property: 'hostel' }); await c.click('Type in a bill');
    await must(c, dlgHas('No bill is set to Govt bill yet.'), 'the dialog does not say why there is nothing to pick');
  });

  const METER_ACCT = uAcct(2, { charge_method: 'submeter', rate_paise: 800, meter_scope: 'property', split_rule: 'equal', require_photo: true });
  const mockMeter = (c, readings = []) => {
    mockUtil(c, [METER_ACCT]);
    c.mock('GET', /\/utility-accounts\/[^/]+\/readings$/, 200, { utility_account: { public_id: METER_ACCT.public_id, utility_type: 'electricity', charge_method: 'submeter', rate_paise: 800, require_photo: true }, readings });
    c.mock('GET', /\/utility-accounts\/[^/]+\/split-preview$/, 200, { shares: SHARES.shares.map((s) => ({ ...s, amount_paise: 13333 })), note: null, total_paise: 39999 });
  };
  const READINGS = [{ public_id: uuidN(701), period_ym: '2026-10', prev_reading: 1100, curr_reading: 1200, units: 100, amount_paise: 80000, has_photo: true, note: null, created_at: '2026-10-30T10:00:00.000Z' }];
  add('e1:meter:next', { property: 'hostel', forms: true, zoom: true }, async (c) => {
    mockMeter(c, READINGS); await c.open('/meters', { property: 'hostel' });
    await mustTexts(c, ['Meter reading', 'Last reading', 'Number on the meter now', 'Photo of the meter', 'Save reading', 'Earlier readings', 'Oct 2026'], 'the reading form lacks a word');
    await c.fill('Number on the meter now', '1250'); await c.sleep(300);
    await mustTexts(c, ['50 units', '₹400', 'Venkata Subrahmanyeswara Rao Kondapalli', '₹133.33'], 'the amount and the shares did not follow the reading');
    await c.click('Save reading'); await must(c, has('A photo of the meter is needed.'), 'a missing photo was not stopped');
  });
  add('e1:meter:first', { property: 'hostel', forms: true }, async (c) => {
    mockMeter(c, []); await c.open('/meters', { property: 'hostel' });
    await mustTexts(c, ['Number on the meter now, to start from', 'Only the first time.'], 'the first reading lacks its words');
    await c.click('Save reading'); await mustTexts(c, ['Enter the number on the meter when you start.', 'Enter the number on the meter now.'], 'an empty first reading was not stopped');
    await c.fill('Number on the meter now, to start from', '500'); await c.fill('Reading to charge up to', '400'); await c.click('Save reading');
    await must(c, has('This cannot be below the last reading (500).'), 'a reading below the start was not stopped');
  });
  add('e1:meter:below', { property: 'hostel', forms: true }, async (c) => {
    mockMeter(c, READINGS); await c.open('/meters', { property: 'hostel' });
    await c.fill('Number on the meter now', '1100'); await c.click('Save reading');
    await must(c, has('This cannot be below the last reading (1200).'), 'a reading below the last one was not stopped');
  });
  add('e1:meter:409', { property: 'hostel', forms: true }, async (c) => {
    mockMeter(c, READINGS); c.mock('POST', /\/readings$/, 409, { error: 'a reading for 2026-11 or later is already entered' });
    await c.open('/meters', { property: 'hostel' }); await c.fill('Number on the meter now', '1250'); await c.upload('input[type=file]', pngFile); await c.click('Save reading');
    await must(c, has('a reading for 2026-11 or later is already entered'), 'a refused reading did not show its reason');
  });
  add('e1:meter:saved', { property: 'hostel', forms: true }, async (c) => {
    mockMeter(c, READINGS); c.mock('POST', /\/readings$/, 201, { reading: { public_id: uuidN(702), period_ym: '2026-11', prev_reading: 1200, curr_reading: 1250, units: 50, amount_paise: 40000, has_photo: true }, bill: bill(6), note: null });
    await c.open('/meters', { property: 'hostel' }); await c.fill('Number on the meter now', '1250'); await c.upload('input[type=file]', pngFile); await c.click('Save reading');
    await mustTexts(c, ['Reading saved', '50 units', '₹400', 'Review the bill', 'Enter another reading'], 'the saved reading lacks a word');
  });
  add('e1:meter:none', { property: 'hostel' }, async (c) => {
    mockUtil(c, [U_ACCOUNTS[3]]); await c.open('/meters', { property: 'hostel' });
    await mustTexts(c, ['No meter to read', 'Open Utilities settings'], 'the page without a meter lacks its words');
  });
  add('e1:meter:pick', { property: 'hostel' }, async (c) => {
    mockUtil(c, U_ACCOUNTS); c.mock('GET', /\/utility-accounts\/[^/]+\/readings$/, 200, { utility_account: { public_id: uuidN(902), utility_type: 'electricity', charge_method: 'submeter', rate_paise: 850, require_photo: true }, readings: [] });
    await c.open('/meters', { property: 'hostel' });
    await mustTexts(c, ['Which meter', 'Pick a meter'], 'the meter picker is missing');
  });

  add('e1:integrations:owner', { property: 'hostel', zoom: true }, async (c) => {
    await c.open('/integrations', { property: 'hostel' });
    await mustTexts(c, ['Integrations', 'Type it in', 'Upload photo or PDF', 'Forward email', 'Auto fetch (BBPS)', 'Needs setup', 'This app never takes the payment', 'Open Utilities settings'], 'the integrations page lacks a word');
  });
  add('e1:integrations:staff', { property: 'hostel' }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); await c.open('/integrations', { property: 'hostel' });
    await mustTexts(c, ['Owner only'], 'staff reached the integrations page');
  });

  // ---- Brick OCR1: scanning prefills forms. Every state stubs the Node answer, so no OCR service is needed.
  const uploadTo = (c, testId, name = 'shot.png', type = 'image/png') => c.ev(`(() => { const i = document.querySelector('[data-testid="${testId}"]'); if (!i) return false; const b = Uint8Array.from(atob('${PNG_B64}'), (ch) => ch.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([b], '${name}', { type: '${type}' })); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const inputHas = (value) => `[...document.querySelectorAll('input, select')].some((i) => i.value === ${JSON.stringify(value)})`;
  const SCAN_PAY = (o = {}) => ({ ocr_available: true, utr_number: '432198765012', amount_paise: 2700000, status_detected: 'success', confidence: { utr_number: 0.9, overall: 0.9 }, duplicate: false, amount_match: 'match', expected_amount_paise: 2700000, ...o });
  const payScan = async (c, answer, as = null) => {
    if (answer) c.mock('POST', /\/ocr\/scan-payment$/, 200, answer);
    if (as) c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5');
    await c.open(`/tenancies/${x.tenancy.public_id}/pay`, { property: 'hostel' });
    await must(c, `document.body.innerText.includes('Upload payment screenshot')`, 'the payment form has no screenshot dropzone');
    await uploadTo(c, 'scan-payment-input');
  };
  add('ocr1:pay:matched', { property: 'hostel', forms: true }, async (c) => {
    await payScan(c, SCAN_PAY());
    await must(c, `document.body.innerText.includes('UTR and amount matched') && ${inputHas('432198765012')} && ${inputHas('27000')}`, 'a matched scan did not prefill the UTR and amount with the green badge');
  });
  add('ocr1:pay:mismatch', { property: 'hostel' }, async (c) => {
    await payScan(c, SCAN_PAY({ amount_paise: 1000000, amount_match: 'mismatch' }));
    await must(c, `document.body.innerText.includes('Amount differs from what is due') && ${inputHas('10000')}`, 'an amount mismatch did not show the amber badge');
  });
  add('ocr1:pay:duplicate', { property: 'hostel' }, async (c) => {
    await payScan(c, SCAN_PAY({ duplicate: true }));
    await must(c, `document.body.innerText.includes('Duplicate UTR: already used')`, 'a duplicate UTR did not show the red badge');
  });
  add('ocr1:pay:low-confidence', { property: 'hostel' }, async (c) => {
    await payScan(c, SCAN_PAY({ confidence: { overall: 0.31 }, amount_match: 'unknown' }));
    await must(c, `!!document.querySelector('[data-testid="scan-low"]') && document.body.innerText.includes('31 percent')`, 'low confidence was hidden');
  });
  add('ocr1:pay:service-down', { property: 'hostel' }, async (c) => {
    await payScan(c, { ocr_available: false });
    await must(c, `document.body.innerText.includes('The scan is not available right now') && document.body.innerText.includes('Amount received') && document.body.innerText.includes('Record payment')`, 'with the service down the manual form must stay');
  });
  add('ocr1:pay:staff', { property: 'hostel' }, async (c) => {
    await payScan(c, SCAN_PAY(), 'staff');
    await must(c, `document.body.innerText.includes('UTR and amount matched')`, 'staff cannot scan a payment screenshot');
  });
  add('ocr1:verify:scan', { forms: true }, async (c) => {
    verifyLists(c, [SUB(1)]);
    c.mock('POST', /\/ocr\/scan-payment$/, 200, SCAN_PAY({ utr_number: '412345678901', amount_paise: 1250100, duplicate: true }));
    await c.open('/verify'); await c.click('Approve');
    await must(c, `document.body.innerText.includes('Upload payment screenshot')`, 'the verify form has no screenshot dropzone');
    await uploadTo(c, 'verify-scan-input');
    await must(c, `document.body.innerText.includes('UTR and amount matched')`, 'a screenshot of the claimed payment did not match');
  });
  add('ocr1:verify:scan-differs', { forms: true }, async (c) => {
    verifyLists(c, [SUB(1)]);
    c.mock('POST', /\/ocr\/scan-payment$/, 200, SCAN_PAY({ utr_number: '999999999999', duplicate: false }));
    await c.open('/verify'); await c.click('Approve'); await uploadTo(c, 'verify-scan-input');
    await must(c, `document.body.innerText.includes('UTR differs from the claim')`, 'a different UTR was not flagged');
  });
  add('ocr1:tenant:scan-id', { property: 'hostel', forms: true }, async (c) => {
    c.mock('POST', /\/ocr\/scan-id$/, 200, { ocr_available: true, id_proof_type: 'aadhaar', id_proof_last4: '9012', full_name: 'Ravi Kumar Sharma', confidence: { overall: 0.85 } });
    await c.open('/tenants/new', { property: 'hostel' });
    await must(c, `document.body.innerText.includes('Scan ID') && document.body.innerText.includes('Stored safely') && document.body.innerText.includes('The tenant agrees to a scan')`, 'Scan ID, the stored safely note or the consent check is missing');
    await must(c, `document.querySelector('[data-testid="scan-id-input"]').closest('.scan-drop').querySelector('button').disabled`, 'Scan ID works without the consent check');
    await c.clickSel('[data-testid="scan-consent"]');
    await uploadTo(c, 'scan-id-input', 'id.png');
    await must(c, `${inputHas('Ravi Kumar Sharma')} && ${inputHas('aadhaar')} && ${inputHas('9012')} && document.body.innerText.includes('Filled in from the ID')`, 'the ID scan did not fill the name, the type and the last 4');
  });
  add('ocr1:tenant:scan-id-down', { property: 'hostel' }, async (c) => {
    c.mock('POST', /\/ocr\/scan-id$/, 200, { ocr_available: false });
    await c.open('/tenants/new', { property: 'hostel' }); await c.clickSel('[data-testid="scan-consent"]'); await uploadTo(c, 'scan-id-input');
    await must(c, `document.body.innerText.includes('The scan is not available right now') && document.body.innerText.includes('Save tenant')`, 'the manual form must stay when the scan is down');
  });
  add('ocr1:tenant:scan-id-staff', { property: 'hostel' }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    c.mock('POST', /\/ocr\/scan-id$/, 200, { ocr_available: true, id_proof_type: 'pan', id_proof_last4: '234F', full_name: 'Anita Rao', confidence: { overall: 0.8 } });
    await c.open('/tenants/new', { property: 'hostel' }); await c.clickSel('[data-testid="scan-consent"]'); await uploadTo(c, 'scan-id-input');
    await must(c, `${inputHas('Anita Rao')} && ${inputHas('234F')}`, 'staff cannot scan an ID');
  });
  add('ocr1:bills:scan', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('POST', /\/ocr\/scan-bill$/, 200, { ocr_available: true, amount_paise: 214500, due_date: '2026-11-18', period_ym: '2026-11', units: 245, consumer_no: '1234567890', biller_guess: 'BESCOM', confidence: { overall: 0.85 } });
    mockBills(c, []); mockUtil(c, U_ACCOUNTS); await c.open('/bills', { property: 'hostel' }); await c.click('Type in a bill');
    await uploadTo(c, 'scan-bill-input', 'bill.png');
    await must(c, `${dlgHas('Read from the bill (BESCOM)')} && ${inputHas('2145')} && ${inputHas('2026-11-18')} && ${inputHas('245')} && ${inputHas('1234567890')}`, 'the bill scan did not fill the fields');
  });
  add('ocr1:bills:scan-down', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('POST', /\/ocr\/scan-bill$/, 200, { ocr_available: false });
    mockBills(c, []); mockUtil(c, U_ACCOUNTS); await c.open('/bills', { property: 'hostel' }); await c.click('Type in a bill'); await uploadTo(c, 'scan-bill-input');
    await must(c, `${dlgHas('The scan is not available right now')} && ${dlgHas('Add to review')}`, 'the manual bill form must stay when the scan is down');
  });
  const docTenant = async (c, as) => {
    c.mock('GET', /\/tenancies\/[^/]+\/document-text$/, 200, { text: null, saved_at: null });
    c.mock('POST', /\/ocr\/scan-document$/, 200, { ocr_available: true, saved: true, preview: 'Rental agreement between the owner and the tenant. Aadhaar XXXX XXXX 9012.', characters: 1840, confidence: { overall: 0.8 } });
    if (as) c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    await c.open('/tenants', { property: 'hostel' }); const x = await tenancyOf(c, 'Dorm Tenant 5');
    await c.open(`/tenants/${x.tenant.public_id}`, { property: 'hostel' });
    await must(c, `document.body.innerText.includes('Documents') && document.body.innerText.includes('Upload agreement or notice')`, 'the tenant page has no Documents area');
    await uploadTo(c, 'scan-document-input', 'agreement.png');
    await must(c, `document.body.innerText.includes('Text saved (1840 characters)') && !!document.querySelector('[data-testid="doc-preview"]')`, 'the extracted text is not shown as saved');
  };
  add('ocr1:doc:upload', { property: 'hostel' }, async (c) => { await docTenant(c, null); });
  add('ocr1:doc:upload-staff', { property: 'hostel' }, async (c) => { await docTenant(c, 'staff'); });
  add('ocr1:integrations:on', { property: 'hostel' }, async (c) => {
    c.mock('GET', /\/ocr\/status$/, 200, { ocr_available: true });
    await c.open('/integrations', { property: 'hostel' });
    await mustTexts(c, ['Bills you upload are read for you', 'On', 'Needs setup'], 'the upload row is not On when the service answers');
  });
  const sideVisible = (c) => c.ev(`!!document.querySelector('.side-nav') && getComputedStyle(document.querySelector('.side-nav')).display !== 'none'`);
  add('e1:nav:badge', { property: 'hostel', skipBottom: true }, async (c) => {
    mockBills(c, BILLS, 3); await c.open('/home', { property: 'hostel' });
    if (await sideVisible(c)) {
      await must(c, `!!document.querySelector('.side-nav [aria-label="Bills, 3 to review"]') && !!document.querySelector('.side-nav a[href$="/meters"]')`, 'the side menu lacks Bills with its count, or Meter reading');
    } else {
      await c.click('More, 3 bills to review'); await mustTexts(c, ['Bills', 'Meter reading'], 'the More sheet lacks Bills or Meter reading');
      await must(c, `!!document.querySelector('.sheet [aria-label="3 to review"]')`, 'the More sheet shows no count on Bills');
    }
  });
  add('e1:nav:staff', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); mockBills(c, BILLS, 3); await c.open('/home', { property: 'hostel' });
    if (await sideVisible(c)) await must(c, `!!document.querySelector('.side-nav a[href$="/bills"]') && !document.querySelector('.side-nav a[href$="/integrations"]')`, 'staff see Integrations or miss Bills');
    else { await c.click('More, 3 bills to review'); await must(c, `!document.querySelector('.sheet a[href$="/integrations"]') && !!document.querySelector('.sheet a[href$="/bills"]')`, 'staff see Integrations or miss Bills in More'); }
  });
  add('e1:dashboard:tile', { property: 'hostel' }, async (c) => {
    await c.open('/home', { property: 'hostel' }); await mustTexts(c, ['Bills to review'], 'the dashboard lacks the Bills tile');
  });

  if (withFlows) {
    const pathIs = (re) => `${re}.test(location.pathname)`;
    const dClean = () => { try { execFileSync(process.execPath, [join(ROOT, '..', 'backend', 'dev', 'cleanup_walk.js')], { cwd: join(ROOT, '..', 'backend'), stdio: 'ignore' }); } catch { /* reported by the next state */ } };
    add('flow:d1:ratecard', { property: 'hostel', skipBottom: true }, async (c) => {
      dClean();
      try {
        await c.open('/rooms', { property: 'hostel' });
        // a property of its own, so the stress properties keep an empty rate card
        const prop = await c.api('POST', '/properties', { name: 'D1 Walk PG', type: 'pg' });
        if (prop.status !== 201) throw new Error(`could not create the property: ${JSON.stringify(prop.body)}`);
        const pid = prop.body.property.public_id;
        const floor = await c.api('POST', `/buildings/${prop.body.default_building.public_id}/floors`, { label: 'Ground', sort_order: 0 });
        const floorId = floor.body.floor.public_id;
        const at = (path) => c.open(path, { propertyRaw: pid });

        // 1. set the rate card
        await at(cardUrl);
        await must(c, `[...document.querySelectorAll('.rc-row input')].every((i) => i.value === '') && document.body.innerText.includes('Not set')`, 'a new property has a rate card that is not empty');
        await c.fill('Rent per bed, single', '14000'); await c.fill('Rent per bed, double', '9000'); await c.fill('Rent per bed, triple', '7500'); await c.fill('Rent per bed, four', '6000');
        await c.click('Months of rent'); await c.click('2 months'); await c.fill('Suggested due day', '5');
        await c.click('Add a monthly charge'); await dlgFill(c, 'Name', 'D1 Walk Food'); await dlgFill(c, 'Amount per month', '2500'); await dlgBtn(c, 'Add charge');
        await must(c, `!document.querySelector('.dlg') && document.body.innerText.includes('D1 Walk Food')`, 'the monthly charge was not added');
        await c.click('Add a monthly charge'); await dlgFill(c, 'Name', 'D1 Walk Maintenance'); await dlgFill(c, 'Amount per month', '500'); await dlgBtn(c, 'Add charge');
        await must(c, `!document.querySelector('.dlg') && document.body.innerText.includes('D1 Walk Maintenance')`, 'the second charge was not added');
        await c.click('Save rate card');
        await must(c, `document.body.innerText.includes('Saved. New rooms and tenants will use these values.')`, 'saving the rate card did not work');
        const sr = (await c.api('GET', `/properties/${pid}/sharing-rents`)).body.sharing_rents;
        if (sr.map((r) => `${r.sharing_type}:${r.rent_paise}`).join() !== 'single:1400000,double:900000,triple:750000,four:600000') throw new Error('the sharing rents are not saved');
        const cfg = (await c.api('GET', `/properties/${pid}/config`)).body.config;
        if (cfg.deposit_mode !== 'months' || cfg.deposit_months !== 2 || cfg.due_day_default !== 5) throw new Error('the deposit and the due day are not saved');

        // 2. a triple room: beds and rent come from the card
        await at('/rooms/add');
        await sharingChip(c, 'Triple (3)'); await c.sleep(300);
        await must(c, `[...document.querySelectorAll('input')].some((i) => i.value === '7500' && i.disabled) && document.body.innerText.includes('A, B, C')`, 'the triple room did not show the rent and the beds from the card');
        await c.fill('Room name', 'D1 Walk 301'); await c.click('Save room');
        await must(c, `location.pathname === '/rooms'`, 'saving the room did not return to the list');
        const room = allRooms((await c.api('GET', `/properties/${pid}/structure`)).body).find((r) => r.name === 'D1 Walk 301');
        if (!room || room.capacity !== 3 || room.base_rent_paise !== 750000 || room.beds.length !== 3) throw new Error('the room is not 3 beds at 7,500');

        // 3. a tenant: the first bill has the deposit and the extras, every line editable
        const tenant = await c.api('POST', '/tenants', { name: 'T2 Walk D1', phone: `90000${String(10000 + Math.floor(Math.random() * 9999))}` });
        if (tenant.status !== 201) throw new Error(`no tenant: ${JSON.stringify(tenant.body)}`);
        await at(`/tenancies/new?tenant=${tenant.body.tenant.public_id}&bed=${room.beds[0].public_id}`);
        await must(c, cardHas('D1 Walk Food', 'D1 Walk Maintenance', 'Deposit (one time)', 'Due now, with the deposit', 'every month, due on day 5') + ` && [...document.querySelectorAll('input')].some((i) => i.value === '15000')`, 'the first bill lacks the deposit or the extras');
        // 4. edit one value: this tenant pays on day 12
        await c.fill('Rent is due on day', '12'); await c.sleep(150);
        await must(c, `document.body.innerText.includes('due on day 12')`, 'the preview did not follow the edited day');
        await c.click('Assign the unit');
        await must(c, `${pathIs('/\\/tenants\\/[0-9a-f-]{36}$/')}`, 'assigning did not open the tenant');
        const tn = (await c.api('GET', `/tenancies?tenant_id=${tenant.body.tenant.public_id}`)).body.tenancies[0];
        const detail = (await c.api('GET', `/tenancies/${tn.public_id}`)).body.tenancy;
        if (detail.due_day !== 12) throw new Error(`the due day is ${detail.due_day}, not the 12 that was typed`);
        if (detail.deposit_expected_paise !== 1500000) throw new Error('the deposit is not 2 months of 7,500');
        if (detail.extras.length !== 2) throw new Error('the monthly extras are not on the tenancy');
        // 5. change the rate card: a new room takes the new rent, the old one keeps its own
        await at(cardUrl); await c.fill('Rent per bed, triple', '8000'); await c.click('Save rate card');
        await must(c, `document.body.innerText.includes('Saved. New rooms and tenants will use these values.')`, 'changing the rate did not save');
        const again = await c.api('POST', `/floors/${floorId}/rooms`, { name: 'D1 Walk 302', sharing_type: 'triple' });
        if (again.status !== 201 || again.body.room.base_rent_paise !== 800000) throw new Error('a new room did not take the new rent');
        const old = allRooms((await c.api('GET', `/properties/${pid}/structure`)).body).find((r) => r.name === 'D1 Walk 301');
        if (old.base_rent_paise !== 750000) throw new Error('the earlier room changed its rent');
      } finally {
        dClean();
      }
    });

    // Brick E1: configure a submeter, enter a reading with a photo, add the bill to the tenants, see it on a tenant, then undo it.
    add('flow:e1:utilities', { property: 'hostel', skipBottom: true }, async (c) => {
      dClean();
      try {
        await c.open('/rooms', { property: 'hostel' });
        const today = await c.ev(`new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())`);
        const prop = await c.api('POST', '/properties', { name: 'E1 Walk PG', type: 'pg' });
        if (prop.status !== 201) throw new Error(`could not create the property: ${JSON.stringify(prop.body)}`);
        const pid = prop.body.property.public_id;
        const floor = await c.api('POST', `/buildings/${prop.body.default_building.public_id}/floors`, { label: 'Ground', sort_order: 0 });
        const room = await c.api('POST', `/floors/${floor.body.floor.public_id}/rooms`, { name: 'E1 Walk 101', sharing_type: 'double', capacity: 2, base_rent_paise: 900000 });
        if (room.status !== 201) throw new Error(`could not create the room: ${JSON.stringify(room.body)}`);
        const beds = (allRooms((await c.api('GET', `/properties/${pid}/structure`)).body).find((r) => r.name === 'E1 Walk 101') || { beds: [] }).beds;
        const tenants = [];
        for (const [i, name] of ['T2 Walk E1 A', 'T2 Walk E1 B'].entries()) {
          const t = await c.api('POST', '/tenants', { name, phone: `90000${String(10000 + Math.floor(Math.random() * 9999))}` });
          if (t.status !== 201) throw new Error(`no tenant: ${JSON.stringify(t.body)}`);
          const ty = await c.api('POST', '/tenancies', { due_day: 1, tenant_id: t.body.tenant.public_id, bed_id: beds[i].public_id, start_date: today });
          if (ty.status !== 201) throw new Error(`no tenancy: ${JSON.stringify(ty.body)}`);
          tenants.push({ tenant: t.body.tenant, tenancy: ty.body.tenancy });
        }
        const at = (path) => c.open(path, { propertyRaw: pid });

        // 1. the owner chooses how electricity is charged: a submeter for the whole property, shared equally, a photo needed
        await at('/properties/settings?tab=utilities');
        await must(c, `[...document.querySelectorAll('.util-card')].every((x) => x.querySelector('.util-methods [aria-pressed="true"]').textContent.trim() === 'Off')`, 'a new property has a utility that is already charged');
        await c.click('Submeter'); await c.fill('Price of one unit', '8'); await c.fill('Where is the meter?', 'property'); await c.fill('How is the bill shared?', 'equal');
        await clickSwitch(c, 'Ask for a photo of the meter');
        await c.click('Save electricity');
        await must(c, has('Electricity saved.'), 'saving the setting did not work');
        const acct = (await c.api('GET', `/properties/${pid}/utilities`)).body.utility_accounts.find((a) => a.utility_type === 'electricity');
        if (!acct || acct.charge_method !== 'submeter' || acct.rate_paise !== 800 || acct.require_photo !== true || acct.split_rule !== 'equal') throw new Error(`the setting is not saved as typed: ${JSON.stringify(acct)}`);

        // 2. a reading with a photo: the amount and the share of each tenant show before it is saved
        await at('/meters');
        await c.fill('Number on the meter now, to start from', '100'); await c.fill('Reading to charge up to', '150'); await c.sleep(500);
        await mustTexts(c, ['50 units', '₹400', '₹200'], 'the reading screen did not work out 50 units at 8 rupees, 200 each');
        await c.click('Save reading'); await must(c, has('A photo of the meter is needed.'), 'a reading without the photo was accepted');
        await c.upload('input[type=file]', pngFile); await c.click('Save reading');
        await mustTexts(c, ['Reading saved', '50 units', '₹400', 'Review the bill'], 'the saved reading lacks its summary');
        const dues0 = (await c.api('GET', `/tenancies/${tenants[0].tenancy.public_id}`)).body.tenancy;
        if (dues0.ledger.charges.some((ch) => ch.kind === 'utility')) throw new Error('a utility charge reached the tenant before the owner approved it');

        // 3. review the bill: the photo opens, then add it to the tenants
        await c.click('Review the bill');
        await must(c, `${pathIs('/\\/bills\\/[0-9a-f-]{36}$/')} && ${has('Who pays what')}`, 'the bill did not open');
        await mustTexts(c, ['T2 Walk E1 A', 'T2 Walk E1 B', '₹200', 'View the meter photo'], 'the bill lacks the tenants or the photo');
        await c.click('View the meter photo');
        await must(c, `!!document.querySelector('.dlg img.bill-file-img') && document.querySelector('.dlg img.bill-file-img').naturalWidth > 0`, 'the meter photo did not open');
        await dlgBtn(c, 'Close'); await c.sleep(150);
        await c.click('Add to tenants'); await must(c, dlgHas('Add ₹400 to 2 tenants?'), 'the add question lacks the total');
        await dlgBtn(c, 'Add to tenants');
        await must(c, `${has('The tenants can see their share on their rent.')} && ${has('Undo this bill')}`, 'the bill was not added');

        // 4. the tenant sees the line, with its units and the photo
        const mine = (await c.api('GET', `/tenancies/${tenants[0].tenancy.public_id}`)).body.tenancy;
        const line = mine.ledger.charges.find((ch) => ch.kind === 'utility');
        if (!line || line.amount_paise !== 20000 || !line.utility || line.utility.units !== 50 || line.utility.has_file !== true) throw new Error(`the tenant's utility line is wrong: ${JSON.stringify(line)}`);
        await at(`/tenants/${tenants[0].tenant.public_id}`);
        await mustTexts(c, ['Electricity', '50 units', '₹200', 'View the bill'], 'the tenant bill does not show the utility line');
        const second = (await c.api('GET', `/tenancies/${tenants[1].tenancy.public_id}`)).body.tenancy.ledger.charges.find((ch) => ch.kind === 'utility');
        if (!second || second.amount_paise !== 20000) throw new Error('the second tenant did not get their share');

        // 5. undo it: the owner gives a reason, the lines go
        await at(`/bills/${line.utility.bill_id}`);
        await c.click('Undo this bill'); await dlgFill(c, 'Why', 'E1 walk undo'); await dlgBtn(c, 'Undo bill');
        await must(c, `!document.querySelector('.dlg')`, 'the undo did not finish');
        const after = (await c.api('GET', `/tenancies/${tenants[0].tenancy.public_id}`)).body.tenancy;
        if (after.ledger.charges.some((ch) => ch.kind === 'utility')) throw new Error('the utility line is still on the tenant after the undo');
        const back = (await c.api('GET', `/utility-bills/${line.utility.bill_id}`)).body.bill;
        if (back.status !== 'to_review') throw new Error(`the bill is ${back.status}, not back in review`);
      } finally {
        dClean();
      }
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Brick IM1: bulk import. The states use stubbed answers for the batch (nothing is saved); the flow imports for real into a
  // throwaway property and undoes it again.
  // ---------------------------------------------------------------------------------------------
  const IMP = '11111111-1111-4111-8111-111111111111';
  const impBatch = (over = {}) => ({ public_id: IMP, property: { public_id: uuidN(7), name: 'Sri Venkateswara Sai Residency Boys Hostel', type: 'pg' }, mode: 'full', on_existing: 'skip', original_filename: 'sri-venkateswara-hostel-tenants-december-final-version.csv', status: 'draft', total_rows: 6, valid_rows: 4, created_counts: null, created_at: '2026-03-15T10:00:00.000Z', committed_at: null, reversed_at: null, ...over });
  const impFields = [['name', true], ['phone', true], ['unit_name', true], ['start_date', true], ['sharing', false], ['bed', false], ['rent', false], ['external_ref', false]].map(([field, required]) => ({ field, required, saved_to: 'x' }));
  const impMapping = (needs) => ({
    columns: [
      { index: 0, header: 'Resident full name as printed on the agreement', field: needs ? null : 'name', sample: ['Venkata Satyanarayana Murthy Chittibabu', 'Asha'] },
      { index: 1, header: 'Mobile', field: needs ? null : 'phone', sample: ['9876543210', '9876543211'] },
      { index: 2, header: 'Room', field: 'unit_name', sample: ['201', '201'] },
      { index: 3, header: 'Joined on', field: 'start_date', sample: ['01/03/2026'] },
    ],
    fields: impFields, missing_required: needs ? ['name', 'phone'] : [], ambiguous: [], needs_mapping: needs,
  });
  const impSummary = { rows: 6, ok: 3, warning: 1, error: 2, mode: 'full', will_create: { floors: 1, rooms: 2, beds: 4, tenants: 4, tenancies: 4 }, will_match: { floors: 0, rooms: 1, beds: 1, tenants: 1, tenancies: 0 } };
  const impRow = (n, status, name, msgs) => ({ row_number: n, status, messages: msgs.map((t) => ({ level: status === 'error' ? 'error' : 'warning', text: t })), name, phone: '+919876543210', floor: 'Second', unit: '201', bed: 'A', result: null });
  const IMP_ROWS = [
    impRow(2, 'ok', 'Venkata Satyanarayana Murthy Chittibabu', []), impRow(3, 'warning', 'Asha Rao', ['start_date is in the past, catch-up rent bills will be created from that month']),
    impRow(4, 'error', 'Pneumonoultramicroscopicsilicovolcanoconiosis Resident', ['sharing is required for a new room, so its beds can be created (single, double, triple or four)', 'phone is not a valid mobile number']), impRow(5, 'ok', 'Binu', []),
  ];
  const impMocks = (c, { batch = impBatch(), needs = false, summary = impSummary, rows = IMP_ROWS, total } = {}) => {
    c.mock('GET', new RegExp(`^/imports/${IMP}$`), 200, { import: batch, mapping: impMapping(needs), status_counts: {}, summary });
    c.mock('GET', new RegExp(`^/imports/${IMP}/rows`), 200, { items: rows, page: 1, page_size: 50, total: total === undefined ? rows.length : total });
  };
  const impOpen = (c, extra = {}) => c.open(`/tenants/import?batch=${IMP}`, { property: 'hostel', ...extra });
  const impCounts = { floors: { created: 1, matched: 0 }, rooms: { created: 2, matched: 1 }, beds: { created: 4, matched: 1 }, tenants: { created: 3, matched: 1 }, tenancies: { created: 4, matched: 0 }, opening_deposits: 2, opening_dues: 1 };

  add('im1:step1', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/tenants/import', { property: 'hostel' });
    await mustTexts(c, ['Import tenants', 'Where and how', 'Full setup', 'Contacts only', 'Download CSV', 'Download Excel', 'How it works', 'Nothing is saved until you press Import'], 'step 1 lacks a part');
  });
  add('im1:step1:contacts', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/tenants/import', { property: 'hostel' }); await c.clickSel('.imp-mode:nth-child(2)');
    await must(c, `[...document.querySelectorAll('.imp-mode')].find((b) => b.textContent.includes('Contacts only')).getAttribute('aria-pressed') === 'true'`, 'the Contacts mode did not select');
  });
  add('im1:step1:all-view', { property: 'all', forms: true }, async (c) => { await c.open('/tenants/import', { property: 'all' }); await mustTexts(c, ['Where and how', 'Property'], 'the property choice is missing in the All view'); });
  add('im1:step2:upload', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/tenants/import', { property: 'hostel' }); await c.click('Continue');
    await mustTexts(c, ['Upload your file', 'Choose a file', 'up to 2000 rows'], 'step 2 lacks a part');
  });
  add('im1:step2:upload-error', { property: 'hostel' }, async (c) => {
    c.mock('POST', /^\/imports$/, 400, { error: 'old .xls files are not supported, save the sheet as .xlsx or .csv and upload that' });
    await c.open('/tenants/import', { property: 'hostel' }); await c.click('Continue'); await c.sleep(300);
    await c.ev(`(() => { const i = document.querySelector('[data-testid="import-file"]'); const dt = new DataTransfer(); dt.items.add(new File(['x'], 'old.csv', { type: 'text/csv' })); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
    await mustTexts(c, ['That file could not be used', 'not supported'], 'the upload error did not show');
  });
  add('im1:mapping', { property: 'hostel', forms: true }, async (c) => {
    impMocks(c, { needs: true }); await impOpen(c);
    await mustTexts(c, ['Match your columns', 'We could not match every column', 'Resident full name as printed on the agreement', 'Use this mapping', 'Remember this'], 'the mapping step lacks a part');
  });
  add('im1:preview:errors', { property: 'hostel', forms: true }, async (c) => {
    impMocks(c); await impOpen(c);
    await mustTexts(c, ['Preview', 'Will create', '1 floor, 2 rooms, 4 beds, 4 tenants, 4 tenancies', 'Ready', 'Warnings', 'Errors', 'Download errors', 'Change columns', 'Import 4 rows', 'Stop if any row has an error', 'Venkata Satyanarayana'], 'the preview lacks a part');
  });
  add('im1:preview:filter-errors', { property: 'hostel' }, async (c) => {
    impMocks(c); await impOpen(c); await c.click('Errors'); await c.sleep(300);
    await mustTexts(c, ['Rows'], 'the rows card is missing');
  });
  add('im1:preview:clean', { property: 'hostel' }, async (c) => {
    impMocks(c, { summary: { ...impSummary, ok: 6, warning: 0, error: 0 }, rows: IMP_ROWS.filter((r) => r.status === 'ok') });
    await impOpen(c); await mustTexts(c, ['Import 6 rows'], 'the clean preview has no import button');
    await must(c, `!document.body.innerText.includes('Stop if any row has an error') && !document.body.innerText.includes('Download errors')`, 'a clean preview offers the error actions');
  });
  add('im1:preview:empty-filter', { property: 'hostel' }, async (c) => {
    impMocks(c, { rows: [], total: 0 }); await impOpen(c); await mustTexts(c, ['No rows here'], 'the empty rows state did not show');
  });
  add('im1:preview:many', { property: 'hostel', skipBottom: true }, async (c) => {
    const many = Array.from({ length: 50 }, (_, i) => impRow(i + 2, i % 7 === 0 ? 'error' : 'ok', `Resident ${i}`, i % 7 === 0 ? ['name is required'] : []));
    impMocks(c, { rows: many, total: 120 }); await impOpen(c); await mustTexts(c, ['Show more'], 'the rows list is not paged');
  });
  add('im1:preview:commit-error', { property: 'hostel' }, async (c) => {
    impMocks(c); c.mock('POST', new RegExp(`^/imports/${IMP}/commit$`), 409, { error: 'strict import refused: 2 rows have errors' });
    await impOpen(c); await c.click('Import 4 rows'); await mustTexts(c, ['strict import refused'], 'the commit error did not show');
  });
  add('im1:result', { property: 'hostel' }, async (c) => {
    impMocks(c, { batch: impBatch({ status: 'committed', created_counts: impCounts, committed_at: '2026-03-15T10:05:00.000Z' }) }); await impOpen(c);
    await mustTexts(c, ['Import finished', 'Your data is in', 'Created', 'Already there', 'Floors', 'Tenancies', 'Opening balances', 'no receipt', 'See the tenants', 'Download result', 'Undo this import', 'Import another file'], 'the result lacks a part');
  });
  add('im1:result:undo-dialog', { property: 'hostel', skipBottom: true, forms: true }, async (c) => {
    impMocks(c, { batch: impBatch({ status: 'committed', created_counts: impCounts }) }); await impOpen(c); await c.click('Undo this import');
    await must(c, `!!document.querySelector('.dlg') && document.querySelector('.dlg').innerText.includes('Undo this import?') && document.querySelector('.dlg').innerText.includes('Things that were already there')`, 'the undo dialog did not open');
  });
  add('im1:result:undo-409', { property: 'hostel', skipBottom: true }, async (c) => {
    impMocks(c, { batch: impBatch({ status: 'committed', created_counts: impCounts }) });
    c.mock('POST', new RegExp(`^/imports/${IMP}/reverse$`), 409, { error: 'this import can not be undone: 2 payments recorded against these tenancies' });
    await impOpen(c); await c.click('Undo this import'); await dlgFill(c, 'Reason', 'wrong file'); await dlgBtn(c, 'Undo import');
    await must(c, `${dlgHas('2 payments recorded')}`, 'the refusal did not name what blocks');
  });
  add('im1:result:reversed', { property: 'hostel' }, async (c) => {
    impMocks(c, { batch: impBatch({ status: 'reversed', created_counts: impCounts, reversed_at: '2026-03-15T11:00:00.000Z' }) }); await impOpen(c);
    await mustTexts(c, ['Import undone', 'This import was undone'], 'the undone state did not show');
    await must(c, `!document.body.innerText.includes('Undo this import')`, 'an undone import offers undo again');
  });
  add('im1:result:partial', { property: 'hostel' }, async (c) => {
    // a finished import with failed rows is shown from the commit answer, so open it through the real step: stub the commit
    c.mock('POST', new RegExp(`^/imports/${IMP}/commit$`), 200, { import: impBatch({ status: 'committed', created_counts: impCounts }), counts: impCounts, rows_failed: 2 });
    impMocks(c);
    await impOpen(c); await c.click('Import 4 rows'); await mustTexts(c, ['2 rows could not be imported', 'Download errors'], 'failed rows are not reported');
  });
  add('im3:hub', { property: 'hostel' }, async (c) => {
    await c.open('/import', { property: 'hostel' }); await mustTexts(c, ['Import from a file', 'Properties', 'Rooms', 'Tenants'], 'the import hub lacks a part');
  });
  add('im3:properties:step1', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/import/properties', { property: 'hostel' }); await mustTexts(c, ['Import properties', 'Start from the template', 'Download CSV', 'How it works'], 'the properties import lacks a part');
  });
  add('im3:rooms:step1', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/import/rooms', { property: 'hostel' }); await mustTexts(c, ['Import rooms', 'Which property?', 'Download Excel', 'Continue'], 'the rooms import lacks a part');
  });
  add('im3:rooms:step2', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/import/rooms', { property: 'hostel' }); await c.click('Continue'); await mustTexts(c, ['Upload your file', 'Choose a file'], 'step 2 lacks a part');
  });
  add('im1:tenants:import-button', { property: 'hostel' }, async (c) => {
    await c.open('/tenants', { property: 'hostel' }); await must(c, `!!document.querySelector('a[aria-label="Import from a file"]')`, 'the owner has no Import button on Tenants');
  });
  add('im1:staff:no-import', { property: 'hostel' }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, STAFF_ME);
    await c.open('/tenants', { property: 'hostel' }); await must(c, `!document.querySelector('a[aria-label="Import from a file"]')`, 'staff see the Import button');
    await c.open('/tenants/import', { property: 'hostel' }); await mustTexts(c, ['Owner only'], 'staff can open the import screen');
  });

  // ---------------------------------------------------------------------------------------------
  // Brick PA1: the platform (staff) area and the support banner. Stubbed answers only.
  // ---------------------------------------------------------------------------------------------
  const PAID = uuidN(501);
  const platAccount = (i, over = {}) => ({ public_id: uuidN(510 + i), name: i === 0 ? 'Sri Venkateswara Sai Residency Boys Hostel Near Kukatpally Metro Station' : `Account ${i}`, plan: 'trial', status: 'active', created_at: '2026-01-05T10:00:00.000Z', limits: {}, feature_flags: {}, counts: { properties: 3, units: 24, tenants: 40, active_tenancies: 31, users: 4 }, ...over });
  const platAudit = [
    { public_id: uuidN(521), action: 'impersonation.started', reason: 'ticket 4471: tenant list looks wrong, long reason text to wrap on a phone', meta: {}, created_at: '2026-03-15T10:00:00.000Z', admin: { public_id: uuidN(1), name: 'Support Person' }, account: { public_id: PAID, name: 'Account 0' } },
    { public_id: uuidN(522), action: 'impersonation.request', reason: null, meta: { method: 'GET', route: '/api/v1/tenants/:tenantId', status: 200 }, created_at: '2026-03-15T10:01:00.000Z', admin: { public_id: uuidN(1), name: 'Support Person' }, account: null },
  ];
  const platDetail = { account: platAccount(0), registration: { contact_name: 'Venkata Satyanarayana Murthy Chittibabu', business_name: 'Sri Venkateswara Sai Residency Boys Hostel', email: 'venkata.satyanarayana.murthy.chittibabu@example.com', city: 'Hyderabad', expected_properties: 3, created_at: '2026-01-05T10:00:00.000Z' }, properties: [{ public_id: uuidN(541), name: 'Sri Venkateswara Sai Residency Boys Hostel Near Kukatpally Metro Station', type: 'pg', city: 'Hyderabad', status: 'active' }], users: [{ public_id: uuidN(531), name: 'Venkata Satyanarayana Murthy Chittibabu', role: 'owner', status: 'active', phone_masked: '******3210' }], recent_audit: platAudit, options: { plans: ['free', 'trial', 'pro'], statuses: ['active', 'suspended'], feature_flags: ['bulk_import', 'ocr', 'utilities', 'pay_links'], limits: ['max_properties', 'max_units', 'max_staff'] } };
  const platStats = { accounts: { total: 3, by_plan_status: [] }, users: 9, properties: 8, units: 70, tenants: 120, active_tenancies: 90, open_support_sessions: 1 };
  const platMocks = (c, empty = false) => {
    const list = { items: empty ? [] : [platAccount(0), platAccount(1, { status: 'suspended', plan: 'pro' }), platAccount(2)], next_cursor: null };
    c.mock('GET', /^\/platform\/accounts$/, 200, list);
    c.mock('GET', /^\/platform\/accounts\?/, 200, list);
    c.mock('GET', /^\/platform\/accounts\/[^/?]+$/, 200, platDetail);
    c.mock('GET', /^\/platform\/stats$/, 200, platStats);
    c.mock('GET', /^\/platform\/audit/, 200, { items: platAudit, next_cursor: null });
  };
  const platOpen = async (c, path) => {
    await c.open('/platform', { auth: false });
    await c.ev(`sessionStorage.setItem('crawlup_platform_token', 'stub'); 1`);
    await c.ev(`history.pushState({}, '', ${JSON.stringify(path)}); window.dispatchEvent(new PopStateEvent('popstate')); 1`);
    await c.ev(`location.reload(); 1`); await c.sleep(900);
  };
  add('pa1:login', { auth: false, forms: true }, async (c) => {
    await c.open('/platform', { auth: false }); await c.ev(`sessionStorage.clear(); location.reload(); 1`); await c.sleep(900); await mustTexts(c, ['CrawlUP Platform', 'Staff sign in', 'Email', 'Password', 'Authenticator code', 'Forgot password?', 'Sign in'], 'the platform login lacks a part');
  });
  add('pa1:login:forgot', { auth: false, forms: true }, async (c) => {
    await c.open('/platform', { auth: false }); await c.ev(`sessionStorage.clear(); location.reload(); 1`); await c.sleep(900);
    await c.click('Forgot password?'); await mustTexts(c, ['Forgot password', 'Email', 'Authenticator code', 'New password', 'Set the new password', 'Back to sign in'], 'the forgot password form lacks a part');
  });
  add('pa1:login:locked', { auth: false }, async (c) => {
    c.mock('POST', /^\/platform\/auth\/login$/, 429, { error: 'too many attempts, try again later' });
    await c.open('/platform', { auth: false }); await c.ev(`sessionStorage.clear(); location.reload(); 1`); await c.sleep(900);
    await c.type('input[type=email]', 'staff@crawlup.test'); await c.type('input[type=password]', 'secret-password'); await c.type('input[inputmode=numeric]', '123456'); await c.clickSel('form button[type=submit]');
    await mustTexts(c, ['Too many attempts'], 'the lockout did not show');
  });
  add('pa1:accounts', { auth: false }, async (c) => { platMocks(c); await platOpen(c, '/platform'); await mustTexts(c, ['Accounts', 'Sri Venkateswara', 'suspended', '3 accounts'], 'the accounts list lacks a part'); });
  add('pa1:accounts:empty', { auth: false }, async (c) => { platMocks(c, true); await platOpen(c, '/platform'); await mustTexts(c, ['No accounts'], 'the empty list did not show'); });
  add('pa1:account', { auth: false, forms: true }, async (c) => { platMocks(c); await platOpen(c, `/platform/accounts/${PAID}`); await mustTexts(c, ['View as support', 'Plan, status and limits', 'Feature flags', 'Save changes', 'Recent platform audit', 'Registration form', 'Properties (1)', '******3210'], 'the account detail lacks a part'); });
  add('pa1:account:support-dialog', { auth: false, forms: true, skipBottom: true }, async (c) => {
    platMocks(c); await platOpen(c, `/platform/accounts/${PAID}`); await c.click('View as support');
    await must(c, `!!document.querySelector('.dlg') && document.querySelector('.dlg').innerText.includes('read only')`, 'the support dialog did not open');
  });
  add('pa1:audit', { auth: false }, async (c) => { platMocks(c); await platOpen(c, '/platform/audit'); await mustTexts(c, ['Audit', 'impersonation.started', 'ticket 4471'], 'the audit page lacks a part'); });
  add('pa1:banner', { property: 'hostel', skipBottom: true }, async (c) => {
    await c.open('/tenants', { property: 'hostel' }); // signs in first: c.api needs the page's token
    const me = (await c.api('GET', '/auth/me')).body;
    c.mock('GET', /\/auth\/me$/, 200, { ...me, support_session: { read_only: true, account_name: me.account.name, expires_at: '2026-03-15T10:30:00.000Z' } });
    await c.open('/tenants', { property: 'hostel' });
    await c.until(`!!document.querySelector('.support-exit')`);
    await must(c, `!!document.querySelector('.support-banner') && document.querySelector('.support-banner').innerText.includes('as support, read only') && document.querySelector('.support-exit').getBoundingClientRect().height >= 44`, 'the red support banner is missing or its Exit is too small');
  });

  // ---------------------------------------------------------------------------------------------
  // Brick POL1: Activity filters, the usage meter and plan limit modal, the opening balance retry.
  // ---------------------------------------------------------------------------------------------
  add('pol1:activity', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/activity', { property: 'hostel' });
    await mustTexts(c, ['Activity log', 'Tenancy', 'Rent and charges', 'Payments and verification', 'Property and units', 'Auth and security', 'Today', 'Last 7 days', 'This month', 'Custom'], 'the activity filters lack a control');
  });
  add('pol1:activity:custom', { property: 'hostel', forms: true }, async (c) => {
    await c.open('/activity', { property: 'hostel' }); await c.click('Custom'); await c.sleep(200);
    await must(c, `!!document.getElementById('act-from') && !!document.getElementById('act-to')`, 'the custom range has no date fields');
  });
  add('pol1:activity:category', { property: 'hostel' }, async (c) => {
    await c.open('/activity', { property: 'hostel' }); await c.click('Payments and verification'); await c.sleep(500);
    await must(c, `[...document.querySelectorAll('.chips button')].some((b) => b.textContent.includes('Payments and verification') && b.getAttribute('aria-pressed') === 'true')`, 'the category did not select');
  });
  add('pol1:activity:empty', { property: 'hostel' }, async (c) => {
    c.mock('GET', /^\/activity/, 200, { items: [], next_cursor: null });
    await c.open('/activity', { property: 'hostel' }); await mustTexts(c, ['No activity', 'Nothing matches these filters'], 'the empty state did not show');
  });
  add('pol1:activity:staff', { property: 'hostel' }, async (c) => { c.mock('GET', /\/auth\/me$/, 200, STAFF_ME); await c.open('/activity', { property: 'hostel' }); await mustTexts(c, ['Owner only'], 'staff see the activity'); });
  add('pol1:meter', { property: 'hostel' }, async (c) => {
    c.mock('GET', /^\/account\/usage$/, 200, { plan: 'free', limit: 10, used: 8 });
    await c.open('/tenants', { property: 'hostel' }); await mustTexts(c, ['8 of 10 units used'], 'the usage meter did not show');
  });
  add('pol1:meter:rooms', { property: 'hostel' }, async (c) => {
    c.mock('GET', /^\/account\/usage$/, 200, { plan: 'free', limit: 10, used: 10 });
    await c.open('/rooms', { property: 'hostel' }); await mustTexts(c, ['10 of 10 units used'], 'the usage meter did not show on Rooms');
  });
  add('pol1:meter:none', { property: 'hostel' }, async (c) => {
    c.mock('GET', /^\/account\/usage$/, 200, { plan: 'enterprise', limit: null, used: 40 });
    await c.open('/tenants', { property: 'hostel' }); await must(c, `!document.body.innerText.includes('units used')`, 'an unlimited plan shows a meter');
  });
  add('pol1:limit-modal', { property: 'hostel', skipBottom: true }, async (c) => {
    c.mock('POST', /^\/tenants$/, 403, { error: 'your free plan allows 10 units and 10 are in use', code: 'PLAN_LIMIT_REACHED', used: 10, limit: 10, plan: 'free' });
    await c.open('/tenants/new', { property: 'hostel' }); await c.fill('Full name', 'POL1 Walk Modal'); await c.type('input[type=tel]', '9000099911'); await c.click('Save tenant');
    await must(c, `!!document.querySelector('.dlg') && document.querySelector('.dlg').innerText.includes('plan limit') && document.querySelector('.dlg').innerText.includes('See plans') && document.querySelector('.dlg').innerText.includes('not affected')`, 'the upgrade modal did not show');
  });
  add('pol1:opening-pending', { property: 'hostel' }, async (c) => {
    await c.open('/tenants', { property: 'hostel' });
    const t = (await c.api('GET', '/tenants?q=Dorm%20Tenant%205&limit=1')).body.tenants[0];
    const ty = (await c.api('GET', `/tenancies/${t.current_tenancy.public_id}`)).body;
    c.mock('GET', new RegExp(`^/tenancies/${t.current_tenancy.public_id}$`), 200, { tenancy: { ...ty.tenancy, opening: { deposit_paise: 500000, due_paise: 120000, applied: false, pending: true } } });
    c.mock('POST', /\/opening-balance\/retry$/, 500, { error: 'internal error' });
    await c.open(`/tenants/${t.public_id}`, { property: 'hostel' });
    await mustTexts(c, ['The opening balance was not saved', 'Retry opening balance'], 'the pending opening banner did not show');
    await c.click('Retry opening balance'); await c.sleep(400);
    await mustTexts(c, ['Retry opening balance'], 'the retry button vanished after a failed retry');
  });

  if (withFlows) {
    const imClean = () => { try { execFileSync(process.execPath, [join(ROOT, '..', 'backend', 'dev', 'cleanup_walk.js')], { cwd: join(ROOT, '..', 'backend'), stdio: 'ignore' }); } catch { /* reported by the next state */ } };
    // Imports a small Full file into a throwaway PG: a new triple room and two tenants. Previews it, imports, downloads the result with ids, undoes it.
    add('flow:im1:import-undo', { property: 'hostel', skipBottom: true }, async (c) => {
      imClean();
      let pid = null;
      try {
        await c.open('/rooms', { property: 'hostel' });
        const prop = await c.api('POST', '/properties', { name: 'IM1 Walk PG', type: 'pg' });
        if (prop.status !== 201) throw new Error(`could not create the property: ${JSON.stringify(prop.body)}`);
        pid = prop.body.property.public_id;
        await c.open('/tenants/import', { propertyRaw: pid });
        await c.click('Continue');
        const csv = 'Floor,Room,Sharing,Bed,Name,Mobile,Start Date,Rent,Due Day\nGround,IM1 301,triple,A,T2 Walk IM1 One,9000077701,2026-03-01,7500,5\nGround,IM1 301,triple,B,T2 Walk IM1 Two,9000077702,2026-03-01,7500,5\n';
        await c.ev(`(() => { const i = document.querySelector('[data-testid="import-file"]'); const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(csv)}], 'im1-walk.csv', { type: 'text/csv' })); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
        await mustTexts(c, ['Preview', '1 room, 3 beds, 2 tenants, 2 tenancies', 'Import 2 rows'], 'the preview of the walk file is wrong');
        const before = (await c.api('GET', '/tenants?q=T2%20Walk%20IM1')).body.tenants.length;
        if (before !== 0) throw new Error('the preview created tenants');
        await c.click('Import 2 rows');
        await mustTexts(c, ['Import finished', 'Your data is in', 'See the tenants', 'Download result', 'Undo this import'], 'the result did not show');
        const made = (await c.api('GET', '/tenants?q=T2%20Walk%20IM1')).body.tenants;
        if (made.length !== 2) throw new Error(`the import made ${made.length} tenants, not 2`);
        const batchId = await c.ev(`new URL(location.href).searchParams.get('batch')`);
        const result = await c.ev(`(async () => { const r = await fetch('/api/v1/imports/${batchId}/result.csv', { headers: { Authorization: 'Bearer ' + localStorage.getItem('crawlup_token') } }); return r.status + ' ' + (await r.text()).split('\\n').length; })()`);
        if (!String(result).startsWith('200')) throw new Error(`the result file answered ${result}`);
        await c.click('Undo this import'); await dlgFill(c, 'Reason', 'IM1 walk undo'); await dlgBtn(c, 'Undo import');
        await mustTexts(c, ['Import undone', 'This import was undone'], 'the undo did not finish');
        const left = (await c.api('GET', '/tenants?q=T2%20Walk%20IM1')).body.tenants.length;
        if (left !== 0) throw new Error('the undo left tenants behind');
      } finally {
        if (pid) { try { await c.api('DELETE', `/properties/${pid}`); } catch { /* removed by cleanup */ } }
        imClean();
      }
    });
  }

  // Last on purpose: it ends the session, so no later state may run against it.
  add('u6:account:logout', { skipBottom: true }, async (c) => {
    c.mock('GET', /\/auth\/me$/, 200, OWNER_ME(true));
    await c.open('/account', { property: 'hostel' });
    await must(c, `!!localStorage.getItem('crawlup_property')`, 'the property choice was not stored');
    await c.click('Log out');
    await must(c, `(location.pathname === '/login-host' || location.pathname === '/login') && !localStorage.getItem('crawlup_token') && !localStorage.getItem('crawlup_property')`, 'logging out did not clear the token and the property choice');
  });
  return S;
}

// ---------------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------------
async function main() {
  await checkServers();
  const token = await getToken();
  const propsRes = await (await fetch(`${BASE}/api/v1/properties`, { headers: { authorization: `Bearer ${token}` } })).json();
  const propertyIds = {};
  for (const [key, name] of Object.entries(PROPS)) {
    const found = (propsRes.properties || []).find((p) => p.name === name);
    if (!found) die(`stress property "${name}" is missing. Run: cd backend && npm run seed:stress`);
    propertyIds[key] = found.public_id;
  }

  const { cleanup } = await launchChrome();
  const { send, ev, mocks } = await connect();
  mkdirSync(SHOT_DIR, { recursive: true });

  let bootId = null;
  const boot = { token, property: null, anon: false, stress: true };
  const installBoot = async () => {
    if (bootId) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: bootId });
    const source = `(() => { try { const b = ${JSON.stringify(boot)}; if (b.anon) { localStorage.removeItem('crawlup_token'); } else { localStorage.setItem('crawlup_token', b.token); } if (b.property) { localStorage.setItem('crawlup_property', b.property); } else { localStorage.removeItem('crawlup_property'); } if (b.stress) { localStorage.setItem('crawlup_stress', '1'); } localStorage.removeItem('crawlup_ios_install_hint_dismissed'); } catch (e) { /* storage blocked */ } })();`;
    bootId = (await send('Page.addScriptToEvaluateOnNewDocument', { source })).result.identifier;
  };

  const until = async (cond, ms = 10000) => {
    const end = Date.now() + ms;
    for (;;) {
      let v = false;
      try { v = await ev(cond); } catch { v = false; }
      if (v) return true;
      if (Date.now() > end) return false;
      await sleep(120);
    }
  };
  const ctx = {
    sleep, until, ev,
    mock: (method, path, status, body, delay = 0) => mocks.push({ method, path, status, body, delay }),
    async open(path, { auth = true, property = null, propertyRaw = null, wait = true, as = null } = {}) {
      boot.anon = !auth;
      boot.token = as || token;
      boot.property = propertyRaw || (property === 'all' ? 'all' : property ? propertyIds[property] : null);
      await installBoot();
      await send('Page.navigate', { url: 'about:blank' });
      await sleep(80);
      await send('Page.navigate', { url: BASE + path });
      await until(`document.readyState === 'complete'`);
      if (wait) {
        await until(`!document.querySelector('.skeleton') && !document.querySelector('.spinner') && document.body.innerText.trim().length > 0`, 15000);
        await sleep(300);
      }
    },
    click: (label) => ev(`(() => { const b = [...document.querySelectorAll('button, a')].find((x) => x.textContent.trim() === ${JSON.stringify(label)} || x.getAttribute('aria-label') === ${JSON.stringify(label)}); if (!b) return 'not found'; b.click(); return 'ok'; })()`),
    // Fills the field whose label starts with the given text. Works for inputs, selects and text areas, the way a person would.
    fill: (label, value) => ev(`(() => { const l = [...document.querySelectorAll('label')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!l) return 'label not found: ${label.replace(/'/g, '')}'; const el = document.getElementById(l.htmlFor); if (!el) return 'field not found'; const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; })()`),
    // A request to the API as the signed in user, from inside the page.
    api: (method, path, body) => ev(`(async () => { const r = await fetch('/api/v1' + ${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { Authorization: 'Bearer ' + localStorage.getItem('crawlup_token'), 'content-type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }); let b = null; try { b = await r.json(); } catch (e) { b = null; } return { status: r.status, body: b }; })()`),
    ids: propertyIds,
    // Puts a real file into a file input, the way a person picks it (Brick P1: the payment screenshot).
    upload: async (sel, filePath) => {
      const doc = await send('DOM.getDocument', { depth: 0 });
      const found = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: sel });
      if (!found.result || !found.result.nodeId) throw new Error(`no file input ${sel}`);
      await send('DOM.setFileInputFiles', { files: [filePath], nodeId: found.result.nodeId });
    },
    clickSel: (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return 'not found'; b.click(); return 'ok'; })()`),
    type: (sel, value) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return 'not found'; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 'ok'; })()`),
    fireInstall: () => ev(`(() => { const e = new Event('beforeinstallprompt', { cancelable: true }); e.prompt = async () => {}; e.userChoice = Promise.resolve({ outcome: 'dismissed' }); window.dispatchEvent(e); return 1; })()`),
    offline: (on) => send('Network.emulateNetworkConditions', { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
    setUA: (ua) => send('Emulation.setUserAgentOverride', { userAgent: ua, platform: 'iPhone' }),
  };
  await send('Network.enable');

  const states = buildStates(WITH_FLOWS).filter((s) => !ONLY || ONLY.test(s.id));
  const viewports = (ONLY_VP ? [...VIEWPORTS, ...VIEWPORTS_EXTRA] : VIEWPORTS).filter((v) => !ONLY_VP || `${v.w}x${v.h}` === ONLY_VP);
  const results = [];
  const scrollAreas = new Map();
  const info160 = [];
  const infoFindings = [];

  const setViewport = async (w, h, dsf = 1) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dsf, mobile: w < 768 });
  };
  async function runState(state, vp, extra = {}) {
    mocks.length = 0;
    await ctx.offline(false);
    await send('Emulation.setUserAgentOverride', { userAgent: '' });
    await setViewport(vp.w, vp.h, extra.dsf || 1);
    let error = null;
    try { await state.setup(ctx); } catch (e) { error = e.message; }
    let report = { violations: [], scrollAreas: [] };
    try {
      report = await ev(`(${AUDIT_SOURCE})(${JSON.stringify({ light: Boolean(extra.light), forms: Boolean(state.opts.forms), bottom: !state.opts.skipBottom })})`);
    } catch (e) { error = error || e.message; }
    if (error) report.violations.push({ check: 'state-setup', selector: state.id, detail: error });
    for (const sel of report.scrollAreas) {
      if (!scrollAreas.has(sel)) scrollAreas.set(sel, new Set());
      scrollAreas.get(sel).add(state.id);
    }
    const failed = report.violations.length > 0;
    if (failed || ALL_SHOTS) {
      try {
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(SHOT_DIR, `${state.id.replace(/[^a-z0-9-]/gi, '_')}-${vp.w}x${vp.h}${extra.dsf ? '-zoom200' : ''}.png`), Buffer.from(shot.result.data, 'base64'));
      } catch { /* page gone */ }
    }
    return report;
  }

  console.log(`check:320  ${states.length} states x ${viewports.length} viewports  (${viewports.map((v) => `${v.w}x${v.h}`).join(', ')})\n`);
  for (const state of states) {
    const row = { id: state.id, cells: [], violations: [] };
    for (const vp of viewports) {
      if (state.opts.only && !state.opts.only(vp)) { row.cells.push('n/a'); continue; }
      const report = await runState(state, vp);
      if (vp.info) {
        // Layout findings at an information viewport are only reported. A failed step or assertion of a flow is a real failure everywhere.
        const hard = report.violations.filter((v) => v.check === 'state-setup');
        const soft = report.violations.filter((v) => v.check !== 'state-setup');
        row.cells.push(hard.length > 0 ? `FAIL ${hard.length}` : soft.length === 0 ? 'ok' : `info ${soft.length}`);
        for (const v of soft) infoFindings.push({ id: state.id, ...v, vp: `${vp.w}x${vp.h}` });
        for (const v of hard) row.violations.push({ ...v, vp: `${vp.w}x${vp.h}` });
        continue;
      }
      row.cells.push(report.violations.length === 0 ? 'ok' : `FAIL ${report.violations.length}`);
      for (const v of report.violations) row.violations.push({ ...v, vp: `${vp.w}x${vp.h}` });
    }
    results.push(row);
    process.stdout.write(`${state.id.padEnd(34)} ${row.cells.map((c) => c.padEnd(8)).join(' ')}\n`);
  }

  // 200 percent zoom: a 640 px window at 200 percent is a 320 CSS px layout at device scale factor 2
  const zoomStates = states.filter((s) => s.opts.zoom);
  if (!ONLY_VP || ONLY_VP === '320x720') {
    console.log('\n200 percent zoom (320 CSS px, device scale factor 2), blocking problems only');
    for (const state of zoomStates) {
      const report = await runState({ ...state, id: `${state.id} [zoom 200]`, opts: { ...state.opts, forms: false, skipBottom: true } }, { w: 320, h: 720 }, { light: true, dsf: 2 });
      const row = { id: `${state.id} [zoom 200]`, cells: [report.violations.length === 0 ? 'ok' : `FAIL ${report.violations.length}`], violations: report.violations.map((v) => ({ ...v, vp: '320x720@2x' })) };
      results.push(row);
      process.stdout.write(`${row.id.padEnd(34)} ${row.cells[0]}\n`);
    }
    // 160 CSS px (a phone at 200 percent zoom): information only, below the supported minimum
    for (const state of zoomStates.slice(0, 3)) {
      const report = await runState({ ...state, id: `${state.id} [160px info]`, opts: { ...state.opts, forms: false, skipBottom: true } }, { w: 160, h: 640 }, { light: true });
      info160.push(`${state.id}: ${report.violations.length} finding(s)${report.violations.length ? ` (${[...new Set(report.violations.map((v) => v.check))].join(', ')})` : ''}`);
    }
  }
  cleanup();

  // report
  const failures = results.filter((r) => r.violations.length > 0);
  const total = results.reduce((n, r) => n + r.violations.length, 0);
  const lines = [];
  lines.push(`check:320 report  ${new Date().toISOString()}`);
  lines.push(`states: ${states.length}   viewports: ${viewports.map((v) => `${v.w}x${v.h}`).join(', ')}   zoom 200 runs: ${zoomStates.length}`);
  lines.push(`result: ${total === 0 ? 'PASS, no failures' : `FAIL, ${total} finding(s) in ${failures.length} state(s)`}`);
  lines.push('');
  for (const r of failures) {
    lines.push(`== ${r.id}`);
    const groups = new Map();
    for (const v of r.violations) {
      const key = `${v.check} | ${v.selector} | ${v.detail}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(v.vp);
    }
    for (const [key, vps] of groups) lines.push(`   ${key}   [${[...new Set(vps)].join(', ')}]`);
  }
  lines.push('');
  lines.push(`intentional horizontal scroll areas (data-scroll-x): ${scrollAreas.size}`);
  for (const [sel, ids] of scrollAreas) lines.push(`   ${sel}   in ${[...ids].slice(0, 4).join(', ')}${ids.size > 4 ? `, +${ids.size - 4} more` : ''}`);
  lines.push('');
  lines.push(`wider screens, information only (not failures): ${infoFindings.length} finding(s)`);
  const infoGroups = new Map();
  for (const f of infoFindings) {
    const key = `${f.check} | ${f.selector.replace(/ ".*"$/, '')}`;
    if (!infoGroups.has(key)) infoGroups.set(key, new Set());
    infoGroups.get(key).add(`${f.id}@${f.vp}`);
  }
  for (const [key, ids] of infoGroups) lines.push(`   ${key}   in ${[...ids].slice(0, 3).join(', ')}${ids.size > 3 ? `, +${ids.size - 3} more` : ''}`);
  lines.push('');
  lines.push('below 320 CSS px (information only, 160 px wide):');
  for (const l of info160) lines.push(`   ${l}`);
  writeFileSync(REPORT_FILE, `${lines.join('\n')}\n`);

  console.log(`\n${lines.slice(2, 3).join('')}`);
  if (failures.length) {
    console.log('');
    for (const l of lines.slice(4)) { if (l.startsWith('intentional')) break; console.log(l); }
  }
  console.log(`\nreport: ${REPORT_FILE}\nscreenshots of failures: ${SHOT_DIR}`);
  process.exit(total === 0 ? 0 : 1);
}

main().catch((err) => { console.error('check:320 crashed:', err && err.message, err && err.cause ? `(${err.cause.code || err.cause.message})` : ''); process.exit(2); });
