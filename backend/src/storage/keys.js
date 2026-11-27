'use strict';

// The rules every storage driver shares: a key is 32 random hex characters plus the file type, nothing else. A key with a slash,
// a dot dot or any other shape is refused before it can reach a folder or a bucket path.
const KEY = /^[0-9a-f]{32}\.(jpg|png|webp|pdf)$/;
// Pictures (payment screenshots, meter photos) and PDFs (a bill of the board, Brick E1).
const EXTENSIONS = ['jpg', 'png', 'webp', 'pdf'];
const CONTENT_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };

function assertKey(key) {
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error('invalid storage key');
  return key;
}

function assertExt(ext) {
  if (!EXTENSIONS.includes(ext)) throw new Error('invalid file type');
  return ext;
}

module.exports = { KEY, EXTENSIONS, CONTENT_TYPES, assertKey, assertExt };
