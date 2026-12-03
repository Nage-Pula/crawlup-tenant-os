'use strict';

// Downloads a picture a tenant sent on WhatsApp: GET /{media_id} gives a short lived URL, a second GET with the same bearer token gives the bytes.
// The token is never logged and never put in an error message. Tests replace download() on this object.
const { WHATSAPP } = require('../../config/env');

const MAX_BYTES = 5 * 1024 * 1024;

const media = {
  // Resolves a Buffer. Throws an Error with a safe message (no token, no URL, no id) on any failure.
  async download(mediaId) {
    if (!WHATSAPP.accessToken) throw new Error('whatsapp is not configured');
    if (typeof mediaId !== 'string' || !/^[0-9A-Za-z_-]{1,100}$/.test(mediaId)) throw new Error('bad media id');
    const headers = { Authorization: `Bearer ${WHATSAPP.accessToken}` };
    let meta;
    try {
      const r = await fetch(`https://graph.facebook.com/${WHATSAPP.apiVersion}/${encodeURIComponent(mediaId)}`, { headers, signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`status ${r.status}`);
      meta = await r.json();
    } catch (err) {
      throw new Error(`media lookup failed: ${err && err.name}`);
    }
    // Only Meta's own hosts are followed, so a bad answer can not point the server (and its token) somewhere else.
    let url;
    try { url = new URL(meta && meta.url); } catch (_e) { throw new Error('media lookup gave no url'); }
    if (url.protocol !== 'https:' || !/(^|\.)(fbcdn\.net|facebook\.com|whatsapp\.net)$/i.test(url.hostname)) throw new Error('media url is not a Meta host');
    if (Number(meta.file_size) > MAX_BYTES) throw new Error('media too large');
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`status ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_BYTES) throw new Error('media too large');
      return buf;
    } catch (err) {
      throw new Error(`media download failed: ${err && err.name}`);
    }
  },
};

module.exports = media;
