'use strict';

const pool = require('./pool');
const { newPublicId } = require('../utils/ids');

const SAFE_IDENT = /^[a-z_]+$/;
const SAFE_ORDER = /^[a-z_ ,]+$/i;
const NEVER_UPDATABLE = new Set([
  'id', 'public_id', 'owner_account_id', 'property_id', 'building_id', 'floor_id', 'room_id', 'is_default', 'created_at', 'updated_at',
]);

// columns: fields a service may set on insert (includes the parent key).
// updatable: fields a service may change later. Parent keys, is_default and ids are never updatable.
function makeScopedRepo({ table, columns, updatable }) {
  if (!SAFE_IDENT.test(table)) throw new Error(`Unsafe table name: ${table}`);
  for (const col of columns) {
    if (!SAFE_IDENT.test(col)) throw new Error(`Unsafe column name: ${col}`);
  }
  for (const col of updatable) {
    if (!SAFE_IDENT.test(col)) throw new Error(`Unsafe column name: ${col}`);
    if (!columns.includes(col)) throw new Error(`Updatable column is not a known column: ${col}`);
    if (NEVER_UPDATABLE.has(col)) throw new Error(`Column can never be updated: ${col}`);
  }
  const colSet = new Set(columns);
  const updatableSet = new Set(updatable);

  function backtick(name) {
    return '`' + name + '`';
  }

  async function create(ownerAccountId, data, db = pool) {
    const publicId = newPublicId();
    const allowed = Object.keys(data);
    for (const k of allowed) {
      if (!colSet.has(k)) throw new Error(`Column not allowed on ${table}: ${k}`);
    }

    const fields = ['`owner_account_id`', '`public_id`', ...allowed.map(backtick)];
    const values = [ownerAccountId, publicId, ...allowed.map(k => data[k])];
    const placeholders = fields.map(() => '?').join(',');

    const sql = `INSERT INTO ${backtick(table)} (${fields.join(',')}) VALUES (${placeholders})`;
    const [result] = await db.query(sql, values);

    const [[row]] = await db.query(
      `SELECT * FROM ${backtick(table)} WHERE \`id\` = ? LIMIT 1`,
      [result.insertId]
    );
    return row;
  }

  async function findByPublicId(ownerAccountId, publicId, db = pool) {
    const [[row]] = await db.query(
      `SELECT * FROM ${backtick(table)} WHERE \`public_id\` = ? AND \`owner_account_id\` = ? LIMIT 1`,
      [publicId, ownerAccountId]
    );
    return row || null;
  }

  async function listBy(ownerAccountId, whereColumn, whereValue, orderBy, db = pool) {
    if (!SAFE_ORDER.test(whereColumn)) throw new Error(`Unsafe column: ${whereColumn}`);
    if (!SAFE_ORDER.test(orderBy)) throw new Error(`Unsafe orderBy: ${orderBy}`);
    const sql = `SELECT * FROM ${backtick(table)} WHERE \`owner_account_id\` = ? AND \`${whereColumn}\` = ? ORDER BY ${orderBy}`;
    const [rows] = await db.query(sql, [ownerAccountId, whereValue]);
    return rows;
  }

  async function listByAccount(ownerAccountId, orderBy, db = pool) {
    if (!SAFE_ORDER.test(orderBy)) throw new Error(`Unsafe orderBy: ${orderBy}`);
    const sql = `SELECT * FROM ${backtick(table)} WHERE \`owner_account_id\` = ? ORDER BY ${orderBy}`;
    const [rows] = await db.query(sql, [ownerAccountId]);
    return rows;
  }

  async function updateByPublicId(ownerAccountId, publicId, data, db = pool) {
    const allowed = Object.keys(data);
    for (const k of allowed) {
      if (!updatableSet.has(k)) throw new Error(`Column not updatable on ${table}: ${k}`);
    }
    if (allowed.length === 0) return 0;
    const setClauses = allowed.map(k => `${backtick(k)} = ?`).join(', ');
    const values = [...allowed.map(k => data[k]), publicId, ownerAccountId];
    const sql = `UPDATE ${backtick(table)} SET ${setClauses} WHERE \`public_id\` = ? AND \`owner_account_id\` = ?`;
    const [result] = await db.query(sql, values);
    return result.affectedRows;
  }

  async function deleteByPublicId(ownerAccountId, publicId, db = pool) {
    const [result] = await db.query(
      `DELETE FROM ${backtick(table)} WHERE \`public_id\` = ? AND \`owner_account_id\` = ?`,
      [publicId, ownerAccountId]
    );
    return result.affectedRows;
  }

  return { create, findByPublicId, listBy, listByAccount, updateByPublicId, deleteByPublicId };
}

module.exports = { makeScopedRepo };
