'use strict';

const express = require('express');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { createHash } = require('crypto');
const { RATE_LIMIT } = require('../../config/env');
const { TOKEN_PATTERN } = require('./payLinks.service');
const pub = require('./public.service');
const leads = require('./leads.service');

// The tenant-facing routes. No login, no cookies, no CORS credentials. Every bad token gets the same 404 body.
const NOT_FOUND = { error: 'not found' };

function limiter(limit, windowMs, keyOf) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: false,
    legacyHeaders: false,
    validate: false,
    keyGenerator: keyOf,
    handler: (req, res) => res.status(429).json({ error: 'too many requests, please try again later' }),
  });
}

const tokenKey = (req) => createHash('sha256').update(String(req.params.token)).digest('hex');
const ipKey = (req) => req.ip || 'unknown';

function createPublicRouter(limits = {}) {
  const l = {
    ipMax: RATE_LIMIT.publicIpMax, tokenMax: RATE_LIMIT.publicTokenMax,
    submitIpMax: RATE_LIMIT.publicSubmitIpMax, submitTokenMax: RATE_LIMIT.publicSubmitTokenMax,
    windowMs: RATE_LIMIT.publicWindowMs, leadIpMax: RATE_LIMIT.leadIpMax, leadWindowMs: RATE_LIMIT.leadWindowMs, ...limits,
  };
  const router = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: pub.MAX_SCREENSHOT_BYTES, files: 1, fields: 5, parts: 7 } });

  // Never cached, never indexed, never leaks the link through a referrer.
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  // Order matters: the format of the token is checked before anything else, so a bad token costs one regex and always gets the same 404.
  const ipView   = limiter(l.ipMax, l.windowMs, ipKey);
  const tokView  = limiter(l.tokenMax, l.windowMs, tokenKey);
  const ipSubmit = limiter(l.submitIpMax, l.windowMs, (req) => `submit:${ipKey(req)}`);
  const tokSubmit = limiter(l.submitTokenMax, l.windowMs, tokenKey);
  const shape = (req, res, next) => (TOKEN_PATTERN.test(req.params.token) ? next() : res.status(404).json(NOT_FOUND));

  function fail(res, next, err) {
    if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
    return next(err);
  }

  // The company site lead form (Brick L1). Its own, much stricter limit per IP, and it counts every try, good or bad.
  const ipLead = limiter(l.leadIpMax, l.leadWindowMs, (req) => `lead:${ipKey(req)}`);
  // Non secret settings owner-web needs at boot (browser Sentry DSN, maintenance flag). The vault decides what is public.
  router.get('/runtime-config', (req, res) => res.json(require('../../config/runtimeSettings').publicConfig()));

  router.post('/leads', ipLead, async (req, res, next) => {
    try {
      return res.status(201).json(await leads.createLead(req.body));
    } catch (err) {
      return fail(res, next, err);
    }
  });

  router.get('/pay/:token', ipView, shape, tokView, async (req, res, next) => {
    try {
      return res.json(await pub.getPage(req.params.token));
    } catch (err) { return fail(res, next, err); }
  });

  router.post('/pay/:token/submissions', ipSubmit, shape, tokSubmit, async (req, res, next) => {
    // Token first: an unknown token never gets to upload anything.
    try {
      const link = await pub.findLink(req.params.token);
      if (!link) return res.status(404).json(NOT_FOUND);
    } catch (err) { return fail(res, next, err); }

    upload.single('screenshot')(req, res, async (uploadErr) => {
      if (uploadErr) {
        if (uploadErr.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'screenshot is too large (5 MB at most)' });
        if (uploadErr instanceof multer.MulterError) return res.status(400).json({ error: 'the upload was not accepted' });
        return next(uploadErr);
      }
      try {
        const body = req.body && typeof req.body === 'object' ? { ...req.body } : {};
        const out = await pub.submit(req.params.token, body, req.file || null, {
          ip: req.ip ? String(req.ip).slice(0, 45) : null,
          userAgent: (req.get('user-agent') || '').slice(0, 255) || null,
          requestId: req.id || null,
        });
        return res.status(201).json(out);
      } catch (err) { return fail(res, next, err); }
    });
  });

  return router;
}

module.exports = { createPublicRouter };
