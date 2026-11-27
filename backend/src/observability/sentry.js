'use strict';

// Sentry for the API. The DSN comes from Platform > Settings (SENTRY_DSN, falling back to .env), so it is applied by configure():
// once at boot after the settings load (server.js) and again on every Save. Never starts under test.
require('../config/env');
const Sentry = require('@sentry/node');
const { scrubSentryEvent } = require('./scrub');
const runtime = require('../config/runtimeSettings');

let activeDsn = '';
const underTest = () => process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);

function configure() {
  const dsn = underTest() ? '' : runtime.get('SENTRY_DSN');
  if (dsn === activeDsn) return;
  if (!dsn) {
    Sentry.close(2000).catch(() => {});
  } else {
    Sentry.init({
      dsn,
      environment: process.env.NODE_ENV,
      sendDefaultPii: false,
      tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE) || 0,
      beforeSend: scrubSentryEvent,
      beforeBreadcrumb: (b) => ({ ...b, data: undefined }),
    });
  }
  activeDsn = dsn;
}

// Boot with the .env value at once; server.js calls configure() again after the vault loads.
configure();
runtime.onChange(configure);

module.exports = { Sentry, configure, isEnabled: () => Boolean(activeDsn) };
