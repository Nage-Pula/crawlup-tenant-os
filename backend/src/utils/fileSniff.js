'use strict';

// What an uploaded file really is, from its first bytes. The name and the content type the browser sent are never trusted.
// Pictures (jpeg, png, webp) and, where a PDF is allowed, a PDF.
function sniffFile(buf, { allowPdf = false } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (allowPdf && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  return null;
}

module.exports = { sniffFile };
