'use strict';

// MAINTENANCE_MODE (Platform > Settings): while on, every /api call answers 503 except the platform area (so staff can switch it off)
// and the public runtime-config route (so owner-web can learn it is in maintenance). /health stays up for the load balancer.
const runtime = require('../config/runtimeSettings');

const OPEN = ['/api/v1/platform', '/api/v1/public/runtime-config'];

function maintenance(req, res, next) {
  if (!runtime.getBool('MAINTENANCE_MODE')) return next();
  const url = req.originalUrl.split('?')[0];
  if (OPEN.some((p) => url === p || url.startsWith(`${p}/`))) return next();
  res.set('Retry-After', '300');
  return res.status(503).json({ error: 'CrawlUP is down for maintenance. Please try again in a few minutes.', maintenance: true });
}

module.exports = { maintenance };
