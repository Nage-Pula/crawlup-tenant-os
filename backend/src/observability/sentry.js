'use strict';

// Sentry for the API: errors, traces (performance) and structured logs. Everything is read from Platform > Settings
// (SENTRY_DSN, SENTRY_TRACES_SAMPLE_RATE, SENTRY_LOGS_ENABLED, each falling back to .env), so configure() runs once at boot
// after the settings load (server.js) and again on every Save. Never starts under test.
// HTTP and Express tracing come from the SDK default integrations, which hook in because this file loads before express.
require('../config/env');
const Sentry = require('@sentry/node');
const { scrubSentryEvent, scrubSentryLog, scrubSentryTransaction } = require('./scrub');
const runtime = require('../config/runtimeSettings');

let activeSig = '';
let logsOn = false;
const underTest = () => process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);

function settings() {
  const dsn = underTest() ? '' : runtime.get('SENTRY_DSN');
  const rate = Math.min(1, Math.max(0, Number(runtime.get('SENTRY_TRACES_SAMPLE_RATE')) || 0));
  const logs = runtime.getBool('SENTRY_LOGS_ENABLED');
  return { dsn, rate, logs };
}

function configure() {
  const { dsn, rate, logs } = settings();
  const sig = dsn ? `${dsn}|${rate}|${logs}` : '';
  if (sig === activeSig) return;
  if (!dsn) {
    Sentry.close(2000).catch(() => {});
    logsOn = false;
  } else {
    Sentry.init({
      dsn,
      environment: process.env.NODE_ENV,
      sendDefaultPii: false,
      tracesSampleRate: rate,
      // SDK 11 streams spans by default and then ignores beforeSendTransaction; static keeps the scrub below in the path.
      traceLifecycle: 'static',
      enableLogs: logs,
      // Console warnings and errors become logs too (info is left to the request lines in logger.js). Scrubbed by beforeSendLog.
      integrations: logs ? [Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] })] : [],
      beforeSend: scrubSentryEvent,
      beforeSendTransaction: scrubSentryTransaction,
      beforeSendLog: scrubSentryLog,
      beforeBreadcrumb: (b) => ({ ...b, data: undefined }),
    });
    logsOn = logs;
  }
  activeSig = sig;
}

// Boot with the .env value at once; server.js calls configure() again after the vault loads.
configure();
runtime.onChange(configure);

module.exports = { Sentry, configure, isEnabled: () => Boolean(activeSig), logsEnabled: () => logsOn && Boolean(activeSig) };
