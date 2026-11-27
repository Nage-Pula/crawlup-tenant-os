'use strict';

// MySQL has a real JSON type and mysql2 parses it into objects. MariaDB stores JSON as LONGTEXT, so the same columns would arrive
// as strings. This makes MariaDB return exactly what MySQL returns for the JSON columns of this schema (matched by column name,
// which is also the alias every query uses). Anything that is not valid JSON is passed through untouched.
const JSON_COLUMNS = new Set([
  'amenities', 'changes', 'meta', 'receipt_snapshot', 'removed_allocations',
  'headers_json', 'mapping_json', 'created_counts', 'raw_json', 'mapped_json', 'messages_json', 'result_json',
  'limits_json', 'feature_flags_json', 'metadata_json', 'meta_json',
]);

function jsonTypeCast(field, next) {
  if (field.type === 'JSON' || !JSON_COLUMNS.has(field.name)) return next();
  if (field.type !== 'BLOB' && field.type !== 'LONG_BLOB' && field.type !== 'MEDIUM_BLOB' && field.type !== 'TINY_BLOB' && field.type !== 'VAR_STRING' && field.type !== 'STRING') return next();
  const text = field.string();
  if (text === null) return null;
  try { return JSON.parse(text); } catch (e) { return text; }
}

module.exports = { jsonTypeCast, JSON_COLUMNS };
