'use strict';

// Reads an uploaded file (csv, tsv, txt or xlsx) into { headers, rows } of trimmed text cells. Nothing here touches the database.
// A cell in an ID number column is masked to ****last4 right here, so a full ID number never reaches a stored row or a log.

const { parse: parseCsv } = require('csv-parse/sync');
const XLSX = require('xlsx');
const { propError } = require('../properties/errors');
const { isBlank, fieldForHeader, maskIdLike, maskIdCell } = require('./fieldMap');

const MAX_ROWS = 2000;
const MAX_COLUMNS = 60;
const MAX_CELL = 600;

function extOf(name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

function detectDelimiter(text, ext) {
  if (ext === 'tsv') return '\t';
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  let best = ',';
  let bestCount = 0;
  for (const d of [',', '\t', ';', '|']) {
    const count = firstLine.split(d).length - 1;
    if (count > bestCount) { best = d; bestCount = count; }
  }
  return best;
}

function cellText(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim().slice(0, MAX_CELL);
}

function readMatrix(buffer, filename) {
  const ext = extOf(filename);
  if (ext === 'xls') throw propError(400, 'old .xls files are not supported, save the sheet as .xlsx or .csv and upload that');
  if (!['csv', 'tsv', 'txt', 'xlsx'].includes(ext)) throw propError(400, 'the file must be .csv, .tsv, .txt or .xlsx');
  if (!buffer || buffer.length === 0) throw propError(400, 'the file is empty');

  if (ext === 'xlsx') {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) throw propError(400, 'this is not a valid .xlsx file');
    let wb;
    try {
      wb = XLSX.read(buffer, { type: 'buffer', cellDates: false, cellFormula: false, cellHTML: false, cellStyles: false, sheetRows: MAX_ROWS + 50 });
    } catch (_err) {
      throw propError(400, 'this .xlsx file could not be read');
    }
    const name = wb.SheetNames.find((n) => n.toLowerCase() !== 'help') || wb.SheetNames[0];
    if (!name) throw propError(400, 'the workbook has no sheet');
    return XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false });
  }

  if (buffer.includes(0)) throw propError(400, 'this does not look like a text file');
  const text = buffer.toString('utf8').replace(/^﻿/, '');
  try {
    return parseCsv(text, { delimiter: detectDelimiter(text, ext), relax_column_count: true, relax_quotes: true, skip_empty_lines: true, bom: true, trim: true });
  } catch (_err) {
    throw propError(400, 'the file could not be read as a table, check the quotes and separators');
  }
}

function parseFile(buffer, filename) {
  const matrix = readMatrix(buffer, filename).map((r) => (Array.isArray(r) ? r.map(cellText) : []));
  const nonBlank = matrix.filter((r) => r.some((c) => !isBlank(c)));
  if (nonBlank.length === 0) throw propError(400, 'the file has no rows');
  let width = 0;
  for (const r of nonBlank) for (let i = r.length - 1; i >= 0; i -= 1) if (!isBlank(r[i])) { width = Math.max(width, i + 1); break; }
  if (width > MAX_COLUMNS) throw propError(400, `the file has more than ${MAX_COLUMNS} columns`);
  const headers = nonBlank[0].slice(0, width).map((h, i) => (isBlank(h) ? `Column ${i + 1}` : h));
  const dataRows = nonBlank.slice(1);
  if (dataRows.length === 0) throw propError(400, 'the file has a header but no data rows');
  if (dataRows.length > MAX_ROWS) throw propError(400, `the file has ${dataRows.length} rows, the limit is ${MAX_ROWS}. Split it and import the parts one by one`);

  // ID number columns (by header, in either mode) are masked in full, everything else only when a cell looks like an ID.
  const idColumns = new Set(headers.map((h, i) => (fieldForHeader(h, 'full') === 'id_number' ? i : -1)).filter((i) => i >= 0));
  const rows = dataRows.map((r) => headers.map((_, i) => {
    const cell = r[i] === undefined ? '' : r[i];
    return idColumns.has(i) ? maskIdCell(cell) : maskIdLike(cell);
  }));
  return { headers, rows };
}

module.exports = { parseFile, MAX_ROWS, extOf };
