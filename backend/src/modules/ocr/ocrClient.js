'use strict';

const { OCR_SERVICE_URL, OCR_INTERNAL_KEY, OCR_TIMEOUT_MS } = require('../../config/env');

// The one place that talks to the OCR microservice. It never throws: any failure (not configured, down, slow, a bad answer) is
// { available: false }, and the user types the value by hand. It logs the route, the status and the time, never a file name,
// raw text or an ID number. Tests replace scan() and health() on this object.
const client = {
  async scan(route, file) {
    if (!OCR_INTERNAL_KEY) return { available: false, reason: 'not_configured' };
    const started = Date.now();
    try {
      const form = new FormData();
      form.append('file', new Blob([file.buffer]), 'upload');
      const res = await fetch(`${OCR_SERVICE_URL}/extract/${route}`, {
        method: 'POST',
        headers: { 'X-Internal-API-Key': OCR_INTERNAL_KEY },
        body: form,
        signal: AbortSignal.timeout(OCR_TIMEOUT_MS),
      });
      console.log(`ocr route=${route} status=${res.status} ms=${Date.now() - started}`);
      if (!res.ok) return { available: false, reason: `service_${res.status}` };
      const data = await res.json();
      if (!data || typeof data !== 'object') return { available: false, reason: 'bad_answer' };
      return { available: true, data };
    } catch (err) {
      console.warn(`ocr route=${route} failed=${err && err.name} ms=${Date.now() - started}`);
      return { available: false, reason: 'unreachable' };
    }
  },

  // True when the service answers /health with an engine ready. Cached for 15 seconds.
  _cache: { at: 0, value: false },
  async health() {
    const c = client._cache;
    if (Date.now() - c.at < 15000) return c.value;
    let ok = false;
    if (OCR_INTERNAL_KEY) {
      try {
        const res = await fetch(`${OCR_SERVICE_URL}/health`, { signal: AbortSignal.timeout(1500) });
        const j = res.ok ? await res.json() : null;
        ok = Boolean(j && j.ok);
      } catch (err) {
        ok = false;
      }
    }
    client._cache = { at: Date.now(), value: ok };
    return ok;
  },
};

module.exports = client;
