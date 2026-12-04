'use strict';

require('./observability/sentry'); // first, so Sentry can instrument everything loaded after it
const app = require('./app');
const pool = require('./db/pool');
const { PORT, HOST } = require('./config/env');

const onListen = () => console.log(`backend listening on ${HOST ? `${HOST}:` : 'port '}${PORT}`);

// Load the runtime settings vault before taking traffic. A failure (table missing, bad key) is logged and the .env fallbacks are used.
const runtime = require('./config/runtimeSettings');
const server = require('http').createServer(app);
runtime.load()
  .then(() => require('./observability/sentry').configure())
  // The live message templates (Platform > Message templates), read once here, then refreshed every 30 seconds. A failure leaves the old settings in charge.
  .then(() => require('./modules/message_templates/registry').load())
  .catch((err) => console.error(`runtime settings not loaded (${err && (err.code || err.name)}), using .env values`))
  .finally(() => { if (HOST) server.listen(PORT, HOST, onListen); else server.listen(PORT, onListen); });

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`received ${signal}, shutting down`);

  const forceExit = setTimeout(() => process.exit(1), 10000);
  forceExit.unref();

  server.close(async () => {
    try {
      await pool.end();
    } catch (_err) {
      // pool already closed or never connected
    }
    process.exit(0);
  });

  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
