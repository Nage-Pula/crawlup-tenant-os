'use strict';

// RFC 6238 time based one time codes (6 digits, 30 seconds, SHA1), with no dependency. The secret is stored encrypted (AES-256-GCM)
// under a key from PLATFORM_TOTP_KEY, or from JWT_SECRET when that is not set.

const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

function base32(buf) {
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < bits.length; i += 5) out += ALPHABET[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}

function unbase32(text) {
  let bits = '';
  for (const c of text.toUpperCase().replace(/=+$/, '')) bits += ALPHABET.indexOf(c).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function newSecret() {
  return base32(crypto.randomBytes(20));
}

function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}

const stepNow = (now = Date.now()) => Math.floor(now / 1000 / STEP);

// Returns the matching time step (so a code can be used once) or null. One step either side is allowed for clock drift.
function verify(secret, code, now = Date.now()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const base = stepNow(now);
  for (const s of [base, base - 1, base + 1]) {
    const want = Buffer.from(codeAt(secret, s));
    if (crypto.timingSafeEqual(want, Buffer.from(code))) return s;
  }
  return null;
}

function key() {
  return crypto.createHash('sha256').update(process.env.PLATFORM_TOTP_KEY || process.env.JWT_SECRET || '').digest();
}

function seal(secret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64')).join('.');
}

function open(sealed) {
  const [iv, tag, ct] = String(sealed).split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

function otpauthUri(email, secret) {
  return `otpauth://totp/CrawlUP%20Platform:${encodeURIComponent(email)}?secret=${secret}&issuer=CrawlUP%20Platform&digits=6&period=30`;
}

module.exports = { newSecret, verify, seal, open, otpauthUri, codeAt, stepNow };
