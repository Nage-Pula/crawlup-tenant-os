'use strict';

// Files the import hands back: the template, the result with every public id, the errors to fix and re-upload (Brick IM1).
// Text cells that start with = + - @ get a leading quote so a spreadsheet never runs them as a formula.

const XLSX = require('xlsx');
const { FIELDS } = require('./fieldMap');
const unitRules = require('../properties/unitRules');

function safe(v) {
  if (v === undefined || v === null) return '';
  const s = String(v);
  return /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
}

function csvCell(v) {
  const s = safe(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows) {
  return `﻿${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

function toXlsx(sheets) {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows.map((r) => r.map(safe))), name);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

// The columns that make sense for this mode and property type, in a sensible order.
function templateColumns(mode, propertyType) {
  if (mode === 'contacts') return ['name', 'phone', 'email', 'id_type', 'id_number', 'external_ref', 'notes'];
  const kinds = Object.keys(unitRules.UNIT_RULES[propertyType] || {});
  const hasBeds = ['pg', 'hostel', 'mixed_use', 'coworking'].includes(propertyType);
  const cols = ['floor_name', 'unit_name'];
  if (kinds.length > 1) cols.push('unit_category');
  if (['pg', 'hostel', 'mixed_use'].includes(propertyType)) cols.push('sharing');
  if (propertyType === 'coworking') cols.push('capacity');
  if (hasBeds) cols.push('bed');
  if (propertyType !== 'pg' && propertyType !== 'hostel') cols.push('bhk', 'area_sqft');
  cols.push('rent', 'name', 'phone', 'email', 'id_type', 'id_number');
  if (['commercial', 'mixed_use'].includes(propertyType)) cols.push('business_name', 'gstin');
  cols.push('start_date', 'due_day', 'deposit_expected', 'deposit_held', 'opening_due', 'external_ref', 'notes');
  return cols;
}

const HELP = {
  floor_name: 'Floor name. Blank means Ground. A floor that does not exist is created.',
  unit_name: 'Room, flat, shop or office name. Required. A unit that does not exist is created.',
  unit_category: 'room, flat, shop, office, house or cabin, only where the property allows more than one kind.',
  sharing: 'single, double, triple or four (or 1 to 4). Needed when the room is new: it decides how many beds are created.',
  capacity: 'Number of desks for a new desk hall.',
  bed: 'The bed label (A, B, C ... or 1, 2, 3 ...). Needed for rooms with beds. Leave empty for flats, shops and offices.',
  bhk: 'For a new flat or house, for example 2BHK.',
  area_sqft: 'For a new flat, shop or office. Needed for units rented per sq ft.',
  rent: 'Monthly rent in rupees. For a new unit it becomes the unit rent, otherwise the rate card is used. For an existing unit it is this tenant rent.',
  name: 'Tenant name. Required.',
  phone: 'Tenant mobile number. Required. 10 digits, +91 and spaces are fine.',
  email: 'Optional.',
  id_type: 'aadhaar, pan, passport, driving licence, voter id or other.',
  id_number: 'Only the last 4 characters are kept. The full number is never stored.',
  business_name: 'Commercial and mixed use properties only.',
  gstin: 'Commercial and mixed use properties only.',
  start_date: 'Move in date, required. yyyy-mm-dd or dd/mm/yyyy. A past date creates catch-up rent bills.',
  due_day: 'Rent due day, 1 to 28. Blank uses the suggested due day of the rate card.',
  deposit_expected: 'Deposit agreed, in rupees. Blank uses the rate card.',
  deposit_held: 'Deposit already received before CrawlUP. Shown as held, with no receipt, and never counted as collected.',
  opening_due: 'Rent or dues still unpaid from before CrawlUP. Shows in dues, with no receipt.',
  external_ref: 'Your own id for this tenant. Also used to match the same tenant on a later import.',
  notes: 'Optional.',
};

function templateRows(mode, propertyType) {
  return [templateColumns(mode, propertyType)];
}

function helpSheet(mode, propertyType, structure) {
  const cols = templateColumns(mode, propertyType);
  const rows = [['Column', 'What to put', 'Saved to']];
  for (const c of cols) rows.push([c, HELP[c] || '', FIELDS[c] ? FIELDS[c].table : '']);
  rows.push([], ['Nothing is saved until you press Import. A second import of the same file adds nothing new.']);
  if (structure && structure.length) {
    rows.push([], ['Floor', 'Unit', 'Beds (free beds in brackets)']);
    for (const s of structure) rows.push([s.floor, s.unit, s.beds]);
  }
  return rows;
}

// Result: one row per input row, with what happened and every public id.
function resultRows(rows) {
  const out = [['row', 'status', 'message', 'name', 'phone', 'floor', 'unit', 'bed', 'floor_id', 'floor_result', 'room_id', 'room_result', 'bed_id', 'bed_result', 'tenant_id', 'tenant_result', 'tenancy_id', 'tenancy_result']];
  for (const r of rows) {
    const res = (r.result_json && r.result_json.entities) || {};
    const m = r.mapped_json || {};
    const pick = (k) => (res[k] ? [res[k].public_id, res[k].action] : ['', '']);
    out.push([r.row_number, r.status, (r.messages_json || []).map((x) => x.text).join('; '), m.name, m.phone, m.floor_name || '', m.unit_name || '', m.bed || '',
      ...pick('floor'), ...pick('room'), ...pick('bed'), ...pick('tenant'), ...pick('tenancy')]);
  }
  return out;
}

function errorRows(headers, rows) {
  const out = [[...headers, 'messages']];
  for (const r of rows) {
    if (!['error', 'warning'].includes(r.status) && !(r.messages_json || []).some((x) => x.level === 'error' || x.level === 'warning')) continue;
    out.push([...r.raw_json, (r.messages_json || []).map((x) => `${x.level}: ${x.text}`).join('; ')]);
  }
  return out;
}

module.exports = { toCsv, toXlsx, templateColumns, templateRows, helpSheet, resultRows, errorRows, safe };
