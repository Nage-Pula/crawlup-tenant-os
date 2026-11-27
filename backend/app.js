'use strict';

// Passenger startup file for the cPanel Node.js App (docs/DEPLOY_CPANEL.md). The real server lives in src/server.js, which listens on
// process.env.PORT (Passenger sets it) and falls back to 4000 when it is not set. On AWS systemd starts src/server.js directly.
require('./src/server');
