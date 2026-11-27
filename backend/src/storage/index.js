'use strict';

const { STORAGE_DRIVER, STORAGE_DIR, S3_BUCKET, AWS_REGION, S3_PREFIX } = require('../config/env');
const { makeLocalDriver } = require('./localDriver');

// One storage driver for the whole app, picked from STORAGE_DRIVER: local (a folder, STORAGE_DIR) or s3 (a private bucket).
// Both implement the same four functions, so no caller knows which one it has. Production refuses to boot when the chosen one is
// not fully set (src/config/envCheck.js); outside production a missing setting just means uploads answer 503.
let driver = null;

function configured() {
  return STORAGE_DRIVER === 's3' ? Boolean(S3_BUCKET && AWS_REGION) : Boolean(STORAGE_DIR);
}

function getStorage() {
  if (!driver) {
    if (STORAGE_DRIVER === 's3') {
      const { makeRealS3Driver } = require('./s3Driver');
      driver = makeRealS3Driver({ bucket: S3_BUCKET, region: AWS_REGION, prefix: S3_PREFIX });
    } else {
      driver = makeLocalDriver(STORAGE_DIR);
    }
  }
  return driver;
}

// For tests that need a driver on another folder or a fake bucket.
function setStorageForTests(next) {
  driver = next;
}

module.exports = { getStorage, configured, setStorageForTests };
