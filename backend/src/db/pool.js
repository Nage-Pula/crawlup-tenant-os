'use strict';

const mysql = require('mysql2/promise');
const config = require('../config/env');
const { withSsl } = require('./ssl');
const { jsonTypeCast } = require('./typeCast');

const pool = mysql.createPool(withSsl({
  host:             config.DB_HOST,
  port:             config.DB_PORT,
  user:             config.DB_USER,
  password:         config.DB_PASSWORD,
  database:         config.DB_NAME,
  waitForConnections: true,
  connectionLimit:  config.DB_POOL_LIMIT,
  namedPlaceholders: false,
  timezone:         'Z',
  charset:          'utf8mb4',
  // Keep idle pooled connections alive so a managed MySQL that closes idle sockets does not hand back a dead connection.
  enableKeepAlive:  true,
  keepAliveInitialDelay: 10000,
  // Calendar dates (move in, due date, paid on) stay the text 'YYYY-MM-DD', never a JavaScript Date that a time zone could shift.
  dateStrings:      ['DATE'],
  typeCast:         jsonTypeCast,
}));

// Every connection runs in UTC so CURRENT_TIMESTAMP defaults match UTC_TIMESTAMP().
pool.pool.on('connection', (conn) => {
  conn.query("SET time_zone = '+00:00'");
});

module.exports = pool;
