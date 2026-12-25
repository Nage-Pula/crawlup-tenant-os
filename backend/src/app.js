'use strict';

const { Sentry } = require('./observability/sentry');
const express   = require('express');
const helmet    = require('helmet');
const cors      = require('cors');
const morgan    = require('morgan');
const rateLimit = require('express-rate-limit');
const { createApiLimiter, createAuthLimiters } = require('./http/rateLimits');

const { IS_DEV, IS_PRODUCTION, CORS_ORIGINS, TRUST_PROXY_HOPS, RATE_LIMIT } = require('./config/env');
const pool          = require('./db/pool');
const { notFound, errorHandler } = require('./middleware/error');
const authRouter       = require('./modules/auth/auth.routes');
const accountRouter    = require('./modules/account/account.routes');
const propertiesRouter = require('./modules/properties/properties.routes');
const tenancyRouter    = require('./modules/tenancy/tenancy.routes');
const ledgerSheetRouter = require('./modules/ledger_sheet/ledgerSheet.routes');
const activityRouter   = require('./modules/audit/audit.routes');
const teamRouter       = require('./modules/team/team.routes');
const utilitiesRouter  = require('./modules/utilities/utilities.routes');
const ocrRouter        = require('./modules/ocr/ocr.routes');
const importsRouter    = require('./modules/imports/imports.routes');
const vacanciesRouter  = require('./modules/vacancies/vacancies.routes');
const reportsRouter    = require('./modules/reports/reports.routes');
const { host: tenantAppHostRouter, mine: tenantMeRouter } = require('./modules/tenantapp/tenantapp.routes');
const { host: roomBusHostRouter, mine: roomBusMeRouter } = require('./modules/room_bus/roomBus.routes');
const notificationsRouter = require('./modules/notifications/notifications.routes');
const searchRouter = require('./modules/search/search.routes');
const platformRouter   = require('./modules/platform/platform.routes');
const purgeRouter      = require('./modules/purge/purge.routes');
const { createPublicRouter } = require('./modules/payments_p1/public.routes');
const { host: onboardingHostRouter, createJoinRouter } = require('./modules/onboarding/onboarding.routes');
const { host: whatsappHubRouter } = require('./modules/whatsapp_hub/hub.routes');
const { host: whatsappBspRouter, gateway: bspGatewayRouter } = require('./modules/whatsapp_bsp/bsp.routes');
const { maintenance } = require('./middleware/maintenance');
const { requestId }    = require('./middleware/requestId');
const { requestLog }   = require('./observability/logger');
const { inputIdGuard } = require('./http/inputGuard');
const { responseIdGuard } = require('./http/responseGuard');
const { systemLogMiddleware } = require('./modules/syslog/systemLog.middleware');
const syslogRouter     = require('./modules/syslog/syslog.routes');
const analyticsRouter  = require('./modules/analytics/analytics.routes');
const whatsappWebhookRouter = require('./modules/whatsapp_webhook/webhook.routes');
const { nowUtc } = require('./utils/datetime');

const app = express();

if (TRUST_PROXY_HOPS > 0) app.set('trust proxy', TRUST_PROXY_HOPS);

function makeLimiter(limit, windowMs) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: 'too many requests, please try again later' }),
  });
}

// Signed in calls are counted per user, unsigned ones per IP; login attempts per IP and phone plus a wider per IP ceiling (src/http/rateLimits.js).
const apiLimiter   = createApiLimiter({ userMax: RATE_LIMIT.apiUserMax, ipMax: RATE_LIMIT.apiMax, windowMs: RATE_LIMIT.apiWindowMs });
const authLimiters = createAuthLimiters({ authMax: RATE_LIMIT.authMax, ipCeiling: RATE_LIMIT.authIpMax, windowMs: RATE_LIMIT.authWindowMs });

function originAllowed(req, origin) {
  if (CORS_ORIGINS.includes(origin)) return true;
  return origin === `${req.protocol}://${req.get('host')}`;
}

function corsGate(req, res, next) {
  const origin = req.headers.origin;
  if (!origin || originAllowed(req, origin)) return next();
  return res.status(403).json({ error: 'origin not allowed' });
}

app.use(requestId);
app.use(helmet());
app.use(requestLog);
app.use(systemLogMiddleware);
app.use(corsGate);
app.use(cors({ origin: true, credentials: true, maxAge: 600, allowedHeaders: ['Authorization', 'Content-Type', 'Accept', 'X-Requested-With', 'X-Request-Id', 'X-Tenancy-Id'], exposedHeaders: ['X-Request-Id', 'X-Refreshed-Token'] }));

if (IS_DEV && process.env.DISABLE_HTTP_LOG !== 'true') {
  app.use(morgan('dev'));
}

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    time: nowUtc().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

app.get('/health/db', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    return res.json({ db: true });
  } catch (_err) {
    return res.status(500).json({ db: false });
  }
});

// WhatsApp webhook: public, raw body for the HMAC check, its own generous limiter, outside the app limiter and the maintenance gate.
app.use('/api/v1/whatsapp/webhook', makeLimiter(1200, 60 * 1000), express.raw({ type: () => true, limit: '1mb' }), whatsappWebhookRouter);

// The developer API of the WhatsApp gateway: signed with an API key, its own limiters (inside the router), so it sits outside the app limiter.
app.use('/api/v1/bsp', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, maintenance, express.json({ limit: '64kb' }), responseIdGuard(IS_PRODUCTION), bspGatewayRouter);

app.use('/api', apiLimiter);
// Nothing under /api may be kept by a browser or a proxy: a cached answer replays its old X-Refreshed-Token header on a 304 and signs the
// person out. A route that needs another value (a file download) sets its own Cache-Control later and wins.
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
// Login attempts only. /auth/config, /auth/me and /auth/refresh are not here: they run on every page load.
app.use(
  ['/api/v1/auth/login-password', '/api/v1/auth/second-factor', '/api/v1/auth/google', '/api/v1/auth/forgot-password', '/api/v1/auth/register', '/api/v1/auth/signup', '/api/v1/platform/auth'],
  ...[express.json(), ...authLimiters].map((mw) => (req, res, next) => (req.method === 'POST' ? mw(req, res, next) : next()))
);

app.use(express.json());
// Ids in a query string or a body must be UUIDs (400 otherwise). Path ids are checked by each router (http/router.js).
app.use('/api', inputIdGuard);
// Test only: fails any response that carries a numeric or non UUID id. Never on in production.
app.use(responseIdGuard(IS_PRODUCTION));

app.use('/api', maintenance);
app.use('/api/v1/platform', platformRouter);
app.use('/api/v1/auth',    authRouter);
app.use('/api/v1/account', accountRouter);
app.use('/api/v1/activity', activityRouter);
app.use('/api/v1/system-logs', syslogRouter);
app.use('/api/v1/analytics', analyticsRouter);
app.use('/api/v1/staff',   teamRouter);
app.use('/api/v1/public',  createJoinRouter());
app.use('/api/v1/public',  createPublicRouter());
app.use('/api/v1/me',      roomBusMeRouter);
app.use('/api/v1/me',      tenantMeRouter);
app.use('/api/v1',         tenantAppHostRouter);
app.use('/api/v1',         roomBusHostRouter);
app.use('/api/v1',         notificationsRouter);
app.use('/api/v1',         onboardingHostRouter);
app.use('/api/v1',         whatsappHubRouter);
app.use('/api/v1',         whatsappBspRouter);
app.use('/api/v1',         searchRouter);
app.use('/api/v1',         purgeRouter);
app.use('/api/v1',         tenancyRouter);
app.use('/api/v1',         ledgerSheetRouter);
app.use('/api/v1',         utilitiesRouter);
app.use('/api/v1',         ocrRouter);
app.use('/api/v1',         importsRouter);
app.use('/api/v1',         vacanciesRouter);
app.use('/api/v1',         reportsRouter);
app.use('/api/v1',         propertiesRouter);

app.use(notFound);
// Always registered: it captures only while a DSN is active, so a DSN saved in Platform > Settings works without a restart.
Sentry.setupExpressErrorHandler(app);
app.use(errorHandler);

module.exports = app;
