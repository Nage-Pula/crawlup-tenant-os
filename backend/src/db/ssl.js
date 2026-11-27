'use strict';

const fs = require('fs');

// TLS options for every MySQL connection the app opens (the pool, migrate, the seeds). Off unless DB_SSL=true, so development
// on a laptop needs nothing. With DB_SSL=true the server certificate IS verified (rejectUnauthorized), against the CA bundle in
// DB_SSL_CA when it is set, and against the normal system roots when it is not. An RDS endpoint needs the RDS CA bundle.
// The bundle is a public file, but it is read from a path and never committed.
// verifyIdentity is what makes mysql2 compare the certificate with the DB_HOST name. Without it only the chain is checked, and any
// certificate from the same CA (the RDS CA signs certificates for every RDS customer) would be accepted for our host.
// The name is only compared when DB_HOST is a host name, not an IP address, so use the RDS endpoint name.
function sslOptions(env = process.env) {
  if (String(env.DB_SSL || '').trim().toLowerCase() !== 'true') return undefined;
  // DB_SSL_REJECT_UNAUTHORIZED=false encrypts but does not verify the server (a quick start on a new RDS). Verify it once the CA bundle is on the server.
  if (String(env.DB_SSL_REJECT_UNAUTHORIZED || '').trim().toLowerCase() === 'false') return { minVersion: 'TLSv1.2', rejectUnauthorized: false };
  const options = { minVersion: 'TLSv1.2', rejectUnauthorized: true, verifyIdentity: true };
  if (env.DB_SSL_CA) {
    try {
      options.ca = fs.readFileSync(env.DB_SSL_CA);
    } catch (err) {
      // The path is a setting, not a secret, but keep the message short and the same everywhere.
      throw new Error(`DB_SSL_CA cannot be read (${err.code || 'error'}). Check the path to the CA bundle.`);
    }
  }
  return options;
}

// Adds the ssl option to a mysql2 options object only when TLS is on, so an unset DB_SSL changes nothing.
function withSsl(options, env = process.env) {
  const ssl = sslOptions(env);
  return ssl ? { ...options, ssl } : options;
}

module.exports = { sslOptions, withSsl };
