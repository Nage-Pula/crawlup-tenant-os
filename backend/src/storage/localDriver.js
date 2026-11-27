'use strict';

const fs = require('fs');
const path = require('path');
const { randomBytes } = require('crypto');

// The local disk storage driver. Files live in a folder OUTSIDE any web root (STORAGE_DIR), the folder is mode 0700 and every file 0600.
// A file gets a random name, is never reachable by a public URL, and is only ever read through an authenticated route.
// The S3 driver (s3Driver.js) implements the same four functions: put, openReadStream, delete, exists.

const { KEY, assertKey, assertExt } = require('./keys');

function makeLocalDriver(dir) {
  if (!dir) throw new Error('STORAGE_DIR is not set');
  const root = path.resolve(dir);

  function ensure() {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(root, 0o700); } catch { /* not ours to change */ }
  }

  function pathOf(key) {
    return path.join(root, assertKey(key));
  }

  return {
    // Stores the bytes under a new random key and returns the key. ext is jpg, png or webp.
    async put(buffer, ext) {
      assertExt(ext);
      ensure();
      const key = `${randomBytes(16).toString('hex')}.${ext}`;
      await fs.promises.writeFile(pathOf(key), buffer, { mode: 0o600, flag: 'wx' });
      return key;
    },
    // A readable stream, or null when the file is not there (deleted by the cleanup job, or never written).
    async openReadStream(key) {
      const file = pathOf(key);
      try {
        await fs.promises.access(file, fs.constants.R_OK);
      } catch {
        return null;
      }
      return fs.createReadStream(file);
    },
    async exists(key) {
      const file = pathOf(key);
      try {
        await fs.promises.access(file, fs.constants.F_OK);
        return true;
      } catch {
        return false;
      }
    },
    // Deleting a file that is already gone is not an error.
    async delete(key) {
      try {
        await fs.promises.unlink(pathOf(key));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    },
  };
}

module.exports = { makeLocalDriver, KEY };
