'use strict';

const { Sentry } = require('./observability/sentry');
const express   = require('express');
const helmet    = require('helmet');
const cors      = require('cors');
const morgan    = require('morgan');
const rateLimit = require('express-rate-limit');

const { IS_DEV, IS_PRODUCTION, CORS_ORIGINS, TRUST_PROXY_HOPS, RATE_LIMIT } = require('./config/env');
const pool          = require('./db/pool');
const { notFound, errorHandler } = require('./middleware/error');
const authRouter       = require('./modules/auth/auth.routes');
const accountRouter    = require('./modules/account/account.routes');
const propertiesRouter = require('./modules/properties/properties.routes');
const tenancyRouter    = require('./modules/tenancy/tenancy.routes');
const activityRouter   = require('./modules/audit/audit.routes');
const teamRouter       = require('./modules/team/team.routes');
const utilitiesRouter  = require('./modules/utilities/utilities.routes');
const ocrRouter        = require('./modules/ocr/ocr.routes');
const importsRouter    = require('./modules/imports/imports.routes');
const platformRouter   = require('./modules/platform/platform.routes');
const { createPublicRouter } = require('./modules/payments_p1/public.routes');
const { maintenance } = require('./middleware/maintenance');
const { requestId }    = require('./middleware/requestId');
const { inputIdGuard } = require('./http/inputGuard');
const { responseIdGuard } = require('./http/responseGuard');
const { systemLogMiddleware } = require('./modules/syslog/systemLog.middleware');
const syslogRouter     = require('./modules/syslog/syslog.routes');
const analyticsRouter  = require('./modules/analytics/analytics.routes');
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

const apiLimiter  = makeLimiter(RATE_LIMIT.apiMax, RATE_LIMIT.apiWindowMs);
const authLimiter = makeLimiter(RATE_LIMIT.authMax, RATE_LIMIT.authWindowMs);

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
app.use(systemLogMiddleware);
app.use(corsGate);
app.use(cors({ origin: true, credentials: true, maxAge: 600, exposedHeaders: ['X-Request-Id', 'X-Refreshed-Token'] }));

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

app.use('/api', apiLimiter);
app.use(
  ['/api/v1/auth/request-otp', '/api/v1/auth/verify-otp', '/api/v1/auth/send-whatsapp-otp', '/api/v1/auth/verify-whatsapp-otp', '/api/v1/auth/login-password', '/api/v1/auth/login-trusted', '/api/v1/auth/register', '/api/v1/auth/register/confirm'],
  authLimiter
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
app.use('/api/v1/public',  createPublicRouter());
app.use('/api/v1',         tenancyRouter);
app.use('/api/v1',         utilitiesRouter);
app.use('/api/v1',         ocrRouter);
app.use('/api/v1',         importsRouter);
app.use('/api/v1',         propertiesRouter);

app.use(notFound);
// Always registered: it captures only while a DSN is active, so a DSN saved in Platform > Settings works without a restart.
Sentry.setupExpressErrorHandler(app);
app.use(errorHandler);

module.exports = app;
