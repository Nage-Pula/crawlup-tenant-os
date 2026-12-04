'use strict';

// Tenant self onboarding (Sprint 3).
//   Host side  (owner): build a form for a property (which catalog fields are included and required), turn it off, read who filled it.
//   Public side (no login): GET the form, POST the answers ONCE. The person can never read back or change what they sent: there is no route that does.
// A submit makes the tenant at once (so the person is in /tenants with the "Onboarded via Form" badge) and rings the host's bell. A tenant that already
// exists in the account (same phone) is matched, never overwritten: only EMPTY columns are filled. If a free room or bed was chosen with a move in date,
// the stay is created with the normal tenancy code; if that is not possible the tenant is kept and the stay choice waits for the host (pending_stay).

const crypto = require('crypto');
const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const config = require('../../config/env');
const { propError, isDuplicate } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const notifications = require('../notifications/notifications.service');
const { newPublicId, isUuid } = require('../../utils/ids');
const { isBedBasis } = require('../../utils/rentBasis');
const ist = require('../../utils/ist');
const { notFound, pathId, iso, today } = require('../tenancy/common');
const catalog = require('./catalog');

const SLUG = /^[A-Za-z0-9_-]{10,40}$/;
const MAX_FORMS_PER_ACCOUNT = 30;
const EARLIEST = '2000-01-01';
const MAX_PEOPLE_IN_UNIT = 30; // people added through the public form to one whole unit

const parse = (v) => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch (_e) { return null; }
};

// The /join page is served by the same web app as /pay, so the link is built on APP_BASE_URL (see utils/appUrls.js; never the marketing site).
const shareBase = () => require('../../utils/appUrls').webOrigin();
const linkOf = (slug) => `${shareBase()}/join/${slug}`;

function formView(r, extra = {}) {
  return {
    public_id: r.public_id, slug: r.slug, link: linkOf(r.slug), title: r.title, description: r.description || null,
    property: { public_id: r.property_public_id, name: r.property_name, type: r.property_type },
    fields: catalog.cleanConfig(parse(r.fields_config_json) || catalog.defaultConfig(), r.property_type),
    auto_create_mode: r.auto_create_mode, is_active: Boolean(r.is_active), earliest_move_in: r.earliest_move_in ? String(r.earliest_move_in).slice(0, 10) : null,
    submissions: Number(r.submission_count || 0), created_at: iso(r.created_at), updated_at: iso(r.updated_at), ...extra,
  };
}

const FORM_SELECT = `SELECT f.*, p.public_id AS property_public_id, p.name AS property_name, p.status AS property_status,
       (SELECT COUNT(*) FROM \`onboarding_submission\` s WHERE s.form_id = f.id) AS submission_count
  FROM \`onboarding_form\` f JOIN \`property\` p ON p.id = f.property_id AND p.owner_account_id = f.account_id`;

async function findForm(owner, publicId) {
  const [[row]] = await pool.query(`${FORM_SELECT} WHERE f.public_id = ? AND f.account_id = ? LIMIT 1`, [pathId(publicId, 'form'), owner]);
  if (!row) throw notFound('form');
  return row;
}

function objectBody(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 60)}`);
  return body;
}

function cleanTitle(v) {
  if (typeof v !== 'string' || v.trim().length < 2 || v.trim().length > 120) throw propError(400, 'title must be 2 to 120 characters');
  return v.trim();
}
function cleanDescription(v) {
  if (v === null) return null;
  if (typeof v !== 'string' || v.trim().length > 400) throw propError(400, 'description must be at most 400 characters');
  return v.trim() || null;
}

// ---------------------------------------------------------------- host side

async function list(owner, query) {
  const q = query || {};
  const where = ['f.account_id = ?']; const params = [owner];
  if (q.property_id !== undefined) {
    if (!isUuid(q.property_id)) throw propError(400, 'property_id is invalid');
    where.push('p.public_id = ?'); params.push(q.property_id.toLowerCase());
  }
  const [rows] = await pool.query(`${FORM_SELECT} WHERE ${where.join(' AND ')} ORDER BY f.id DESC LIMIT 100`, params);
  return { forms: rows.map((r) => formView(r)) };
}

async function get(owner, publicId) {
  return { form: formView(await findForm(owner, publicId)) };
}

async function create(owner, body, ctx) {
  const b = objectBody(body, ['property_id', 'title', 'description', 'fields']);
  if (!isUuid(b.property_id)) throw propError(400, 'property_id is invalid');
  const [[prop]] = await pool.query("SELECT `id`, `public_id`, `name`, `type`, `status` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1", [b.property_id.toLowerCase(), owner]);
  if (!prop) throw notFound('property');
  if (prop.status !== 'active') throw propError(409, 'this property is inactive');
  const [[cnt]] = await pool.query('SELECT COUNT(*) AS c FROM `onboarding_form` WHERE `account_id` = ?', [owner]);
  if (Number(cnt.c) >= MAX_FORMS_PER_ACCOUNT) throw propError(409, `an account can have ${MAX_FORMS_PER_ACCOUNT} forms at most`);
  const title = b.title === undefined ? `Join ${prop.name}` : cleanTitle(b.title);
  const description = b.description === undefined ? null : cleanDescription(b.description);
  const fields = catalog.cleanConfig(b.fields === undefined ? catalog.defaultConfig() : b.fields, prop.type);
  const publicId = newPublicId();
  const slug = crypto.randomBytes(9).toString('base64url');
  await pool.query(
    'INSERT INTO `onboarding_form` (`public_id`, `slug`, `account_id`, `property_id`, `property_type`, `title`, `description`, `fields_config_json`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [publicId, slug, owner, prop.id, prop.type, title, description, JSON.stringify(fields)]
  );
  await audit.record(ctx, { action: ACTIONS.ONBOARDING_FORM, entityType: 'onboarding_form', entityPublicId: publicId, propertyPublicId: prop.public_id, summary: `Made the onboarding form ${audit.quote(title)}` });
  return { form: formView(await findForm(owner, publicId)) };
}

async function update(owner, publicId, body, ctx) {
  const b = objectBody(body, ['title', 'description', 'fields', 'is_active', 'earliest_move_in']);
  const row = await findForm(owner, publicId);
  const sets = []; const params = [];
  if (b.title !== undefined) { sets.push('`title` = ?'); params.push(cleanTitle(b.title)); }
  if (b.description !== undefined) { sets.push('`description` = ?'); params.push(cleanDescription(b.description)); }
  if (b.fields !== undefined) { sets.push('`fields_config_json` = ?'); params.push(JSON.stringify(catalog.cleanConfig(b.fields, row.property_type))); }
  if (b.earliest_move_in !== undefined) {
    if (b.earliest_move_in !== null && (typeof b.earliest_move_in !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.earliest_move_in) || b.earliest_move_in < EARLIEST || b.earliest_move_in > ist.addDays(today(), 366))) throw propError(400, 'earliest_move_in must be a date like 2026-04-01, or empty for any past date');
    sets.push('`earliest_move_in` = ?'); params.push(b.earliest_move_in);
  }
  if (b.is_active !== undefined) {
    if (typeof b.is_active !== 'boolean') throw propError(400, 'is_active must be true or false');
    sets.push('`is_active` = ?'); params.push(b.is_active ? 1 : 0);
  }
  if (sets.length > 0) {
    await pool.query(`UPDATE \`onboarding_form\` SET ${sets.join(', ')} WHERE \`id\` = ? AND \`account_id\` = ?`, [...params, row.id, owner]);
    await audit.record(ctx, { action: ACTIONS.ONBOARDING_FORM, entityType: 'onboarding_form', entityPublicId: row.public_id, propertyPublicId: row.property_public_id, summary: `Changed the onboarding form ${audit.quote(row.title)}${b.is_active === false ? ' (switched off)' : ''}` });
  }
  return { form: formView(await findForm(owner, publicId)) };
}

// Delete the form for good. Its link stops working at once. People who already filled it stay in Tenants (only the form record and its submission log go).
async function remove(owner, publicId, ctx) {
  const row = await findForm(owner, publicId);
  await pool.query('DELETE FROM `onboarding_form` WHERE `id` = ? AND `account_id` = ?', [row.id, owner]);
  await audit.record(ctx, { action: ACTIONS.ONBOARDING_FORM, entityType: 'onboarding_form', entityPublicId: row.public_id, propertyPublicId: row.property_public_id, summary: `Deleted the onboarding form ${audit.quote(row.title)}` });
  return { deleted: true };
}

async function listSubmissions(owner, publicId) {
  const row = await findForm(owner, publicId);
  const [rows] = await pool.query(
    `SELECT s.public_id, s.reference, s.outcome, s.created_at, s.submitted_payload_json, te.public_id AS tenant_public_id, te.name AS tenant_name
       FROM \`onboarding_submission\` s LEFT JOIN \`tenant\` te ON te.id = s.tenant_id
      WHERE s.form_id = ? AND s.account_id = ? ORDER BY s.id DESC LIMIT 100`,
    [row.id, owner]
  );
  return {
    submissions: rows.map((r) => {
      const p = parse(r.submitted_payload_json) || {};
      return { public_id: r.public_id, reference: r.reference, outcome: r.outcome, created_at: iso(r.created_at), tenant: r.tenant_public_id ? { public_id: r.tenant_public_id, name: r.tenant_name } : null, stay_request: p.stay || null };
    }),
  };
}

// For the /tenants review: how a tenant came in and what stay they asked for (kept for the host when no stay could be made).
async function reviewOf(owner, tenantId) {
  const [[r]] = await pool.query(
    `SELECT s.reference, s.outcome, s.created_at, s.submitted_payload_json, f.title FROM \`onboarding_submission\` s JOIN \`onboarding_form\` f ON f.id = s.form_id
      WHERE s.account_id = ? AND s.tenant_id = ? ORDER BY s.id DESC LIMIT 1`,
    [owner, tenantId]
  );
  if (!r) return null;
  const p = parse(r.submitted_payload_json) || {};
  return { reference: r.reference, outcome: r.outcome, form_title: r.title, submitted_at: iso(r.created_at), stay_request: p.stay || null, extra: p.extra || null };
}

async function reviewByTenantPublicId(owner, tenantPublicId) {
  const [[t]] = await pool.query('SELECT `id` FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [pathId(tenantPublicId, 'tenant'), owner]);
  if (!t) throw notFound('tenant');
  return { onboarding: await reviewOf(owner, t.id) };
}

// ---------------------------------------------------------------- public side

async function activeFormBySlug(slug, db = pool) {
  if (typeof slug !== 'string' || !SLUG.test(slug)) return null;
  const [[row]] = await db.query(`${FORM_SELECT} WHERE f.slug = ? AND f.is_active = 1 AND p.status = 'active' LIMIT 1`, [slug]);
  return row || null;
}

// Vacant beds and rooms of the property, shaped for a picker. Beds for a shared unit, the whole unit otherwise.
async function freeUnits(form, db = pool) {
  let [rooms] = await db.query(
    `SELECT r.id, r.public_id, r.name, r.rent_basis, r.unit_category, fl.label AS floor_label
       FROM \`room\` r JOIN \`floor\` fl ON fl.id = r.floor_id AND fl.owner_account_id = r.owner_account_id
       JOIN \`building\` bd ON bd.id = fl.building_id AND bd.owner_account_id = fl.owner_account_id
      WHERE bd.property_id = ? AND r.owner_account_id = ? AND r.status = 'active' ORDER BY fl.sort_order, fl.id, r.name LIMIT 400`,
    [form.property_id, form.account_id]
  );
  if (rooms.length === 0) return [];
  // floors in their stored order, rooms inside a floor in natural order (101, 102 ... 110), never 1, 10, 2
  const floorOrder = new Map(); for (const r of rooms) if (!floorOrder.has(r.floor_label)) floorOrder.set(r.floor_label, floorOrder.size);
  rooms = require('../../utils/naturalSort').sortNatural(rooms, (r) => String(floorOrder.get(r.floor_label)).padStart(4, '0'), 'name');
  const ids = rooms.map((r) => r.id);
  const [beds] = await db.query(
    "SELECT b.public_id, b.label, b.room_id FROM `bed` b WHERE b.owner_account_id = ? AND b.room_id IN (?) AND b.status = 'vacant' AND NOT EXISTS (SELECT 1 FROM `tenancy` ty WHERE ty.bed_id = b.id AND ty.status = 'active') ORDER BY b.id",
    [form.account_id, ids]
  );
  const [busy] = await db.query("SELECT DISTINCT `room_id` FROM `tenancy` WHERE `owner_account_id` = ? AND `status` = 'active' AND `bed_id` IS NULL AND `room_id` IN (?)", [form.account_id, ids]);
  const taken = new Set(busy.map((b) => b.room_id));
  // A whole unit (flat, house) stays in the list after the first person joins: 5 or 6 people share it, and each of them fills the form.
  const [people] = await db.query("SELECT t.`room_id`, COUNT(o.`id`) AS occ FROM `tenancy` t LEFT JOIN `tenancy_occupant` o ON o.`tenancy_id` = t.`id` WHERE t.`owner_account_id` = ? AND t.`status` = 'active' AND t.`bed_id` IS NULL AND t.`room_id` IN (?) GROUP BY t.`id`, t.`room_id`", [form.account_id, ids]);
  const headcount = new Map(people.map((p) => [p.room_id, 1 + Number(p.occ)]));
  const out = [];
  for (const r of rooms) {
    if (isBedBasis(r.rent_basis)) {
      const mine = require('../../utils/naturalSort').sortNatural(beds.filter((b) => b.room_id === r.id).map((b) => ({ id: b.public_id, label: b.label })), 'label');
      if (mine.length > 0) out.push({ room_id: r.public_id, name: r.name, floor: r.floor_label, mode: 'bed', beds: mine });
    } else if (!taken.has(r.id)) {
      out.push({ room_id: r.public_id, name: r.name, floor: r.floor_label, mode: 'unit', beds: [] });
    } else if ((headcount.get(r.id) || 1) < MAX_PEOPLE_IN_UNIT) {
      out.push({ room_id: r.public_id, name: r.name, floor: r.floor_label, mode: 'unit', beds: [], shared: true, people: headcount.get(r.id) || 1 });
    }
  }
  return out;
}

const formEarliest = (form) => (form.earliest_move_in && String(form.earliest_move_in).slice(0, 10) > EARLIEST ? String(form.earliest_move_in).slice(0, 10) : EARLIEST);

// GET /public/join/:slug
async function publicForm(slug) {
  const form = await activeFormBySlug(slug);
  if (!form) return null;
  const cfg = catalog.cleanConfig(parse(form.fields_config_json) || catalog.defaultConfig(), form.property_type);
  const words = catalog.unitWords(form.property_type);
  const fields = [];
  for (const c of cfg) {
    if (!c.included) continue;
    const def = catalog.BY_KEY.get(c.key);
    fields.push({
      key: c.key, group: def.group, label: c.key === 'unit' ? words.unit : def.label, type: def.type, required: c.required, options: def.options || null, note: def.note || null,
      ...(c.key === 'agreed_rent' ? { value_rupees: c.value } : {}),
    });
  }
  return {
    title: form.title, description: form.description || null, property: { name: form.property_name, type: form.property_type }, groups: catalog.GROUPS,
    unit_words: words, earliest_move_in: formEarliest(form), latest_move_in: ist.addDays(today(), 366), fields, units: fields.some((f) => f.key === 'unit') ? await freeUnits(form) : [],
  };
}

async function newReference(db) {
  for (let i = 0; i < 6; i += 1) {
    const ref = `ON-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const [[hit]] = await db.query('SELECT 1 AS x FROM `onboarding_submission` WHERE `reference` = ? LIMIT 1', [ref]);
    if (!hit) return ref;
  }
  throw new Error('could not make a reference');
}

// Finds the chosen unit inside THIS form's property. Returns null when it is not free any more.
async function resolveUnit(conn, form, picked) {
  if (!isUuid(picked)) return null;
  const id = picked.toLowerCase();
  const [[bed]] = await conn.query(
    `SELECT b.id AS bed_id, b.public_id AS bed_public_id, b.label, b.status AS bed_status, r.id AS room_id, r.public_id AS room_public_id, r.name AS room_name, r.rent_basis
       FROM \`bed\` b JOIN \`room\` r ON r.id = b.room_id AND r.owner_account_id = b.owner_account_id
       JOIN \`floor\` fl ON fl.id = r.floor_id AND fl.owner_account_id = r.owner_account_id JOIN \`building\` bd ON bd.id = fl.building_id AND bd.owner_account_id = fl.owner_account_id
      WHERE b.public_id = ? AND b.owner_account_id = ? AND bd.property_id = ? AND r.status = 'active' LIMIT 1`,
    [id, form.account_id, form.property_id]
  );
  if (bed) {
    const [[open]] = await conn.query("SELECT COUNT(*) AS c FROM `tenancy` WHERE `bed_id` = ? AND `status` = 'active'", [bed.bed_id]);
    if (bed.bed_status !== 'vacant' || Number(open.c) > 0) return null;
    return { roomPublic: bed.room_public_id, bedPublic: bed.bed_public_id, label: `${bed.room_name} / ${bed.label}`, bedBased: true };
  }
  const [[room]] = await conn.query(
    `SELECT r.id, r.public_id, r.name, r.rent_basis FROM \`room\` r JOIN \`floor\` fl ON fl.id = r.floor_id AND fl.owner_account_id = r.owner_account_id
       JOIN \`building\` bd ON bd.id = fl.building_id AND bd.owner_account_id = fl.owner_account_id
      WHERE r.public_id = ? AND r.owner_account_id = ? AND bd.property_id = ? AND r.status = 'active' LIMIT 1`,
    [id, form.account_id, form.property_id]
  );
  if (!room || isBedBasis(room.rent_basis)) return null;
  const [[open]] = await conn.query("SELECT `id` FROM `tenancy` WHERE `room_id` = ? AND `bed_id` IS NULL AND `status` = 'active' ORDER BY `id` LIMIT 1 FOR UPDATE", [room.id]);
  if (open) {
    // Someone already holds this whole unit: the new person joins it as one more occupant (no second tenancy, no rent of their own).
    const [[cnt]] = await conn.query('SELECT COUNT(*) AS c FROM `tenancy_occupant` WHERE `tenancy_id` = ?', [open.id]);
    if (1 + Number(cnt.c) >= MAX_PEOPLE_IN_UNIT) return null;
    return { roomPublic: room.public_id, bedPublic: null, label: room.name, bedBased: false, joinTenancyId: open.id };
  }
  return { roomPublic: room.public_id, bedPublic: null, label: room.name, bedBased: false };
}

const TENANT_FIELD = {
  email: 'email', emergency_name: 'emergency_contact_name', emergency_phone: 'emergency_contact_phone', gender: 'gender', dob: 'date_of_birth',
  id_proof_type: 'id_proof_type', occupation: 'occupation', company_or_college: 'company_or_college', work_shift: 'work_shift',
  vehicle_number: 'vehicle_number', home_address: 'home_address', id_proof_status: 'id_proof_status',
};

// POST /public/join/:slug { answers: {...} }. Returns { reference, property_name, status: 'received' } or throws a 400/404/409.
async function submit(slug, body, meta) {
  const form = await activeFormBySlug(slug);
  if (!form) return null;
  const input = objectBody(body, ['answers']);
  const answers = input.answers && typeof input.answers === 'object' && !Array.isArray(input.answers) ? input.answers : null;
  if (!answers) throw propError(400, 'answers are required');
  const cfg = catalog.cleanConfig(parse(form.fields_config_json) || catalog.defaultConfig(), form.property_type);
  const included = new Map(cfg.filter((c) => c.included).map((c) => [c.key, c]));
  for (const k of Object.keys(answers)) {
    const def = catalog.BY_KEY.get(k);
    if (!def || !included.has(k) || def.hostOnly || def.readonly) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  }
  const clean = {};
  for (const [key, c] of included) {
    const def = catalog.BY_KEY.get(key);
    if (def.hostOnly || def.readonly) continue;
    let v;
    if (key === 'id_number') {
      const raw = answers[key];
      if (raw === undefined || raw === null || String(raw).trim() === '') v = '';
      else {
        const s = String(raw).replace(/[\s-]/g, '');
        if (!/^[A-Za-z0-9]{4,30}$/.test(s)) throw propError(400, 'ID number must be 4 to 30 letters or digits');
        v = s.slice(-4).toUpperCase(); // only the last 4 are ever kept
      }
    } else v = catalog.cleanAnswer(def, answers[key]);
    if (v === '' && c.required) throw propError(400, `${key === 'unit' ? catalog.unitWords(form.property_type).unit : def.label} is required`);
    if (v !== '') clean[key] = v;
  }
  if (clean.move_in_date && (clean.move_in_date < formEarliest(form) || clean.move_in_date > ist.addDays(today(), 366))) throw propError(400, clean.move_in_date < formEarliest(form) ? `Move-in date can not be before ${formEarliest(form)}. Ask your host if your date is earlier.` : 'Move-in date can be at most one year from today');
  const ownerId = form.account_id;
  const ipHash = meta && meta.ip ? crypto.createHash('sha256').update(`join:${meta.ip}`).digest('hex') : null;

  let done;
  try {
    done = await withTransaction(async (conn) => {
    // One person, one submission per form: the same phone can not send it again (and so can not "edit" it by sending a new one).
    const [[tenantRow]] = await conn.query('SELECT * FROM `tenant` WHERE `owner_account_id` = ? AND `phone` = ? LIMIT 1 FOR UPDATE', [ownerId, clean.mobile]);
    if (tenantRow) {
      const [[again]] = await conn.query('SELECT 1 AS x FROM `onboarding_submission` WHERE `form_id` = ? AND `tenant_id` = ? LIMIT 1', [form.id, tenantRow.id]);
      if (again) throw propError(409, 'This form was already submitted with this number. It can not be changed here: ask your host.');
    }
    let tenant = tenantRow; let outcome = 'pending_stay'; let created = false;
    const patch = {};
    for (const [k, col] of Object.entries(TENANT_FIELD)) if (clean[k] !== undefined) patch[col] = clean[k];
    if (clean.primary_contact !== undefined) patch.is_primary_contact = clean.primary_contact === 'yes' ? 1 : 0;
    if (clean.id_number) patch.id_last4 = clean.id_number;
    const noteParts = [];
    if (clean.deposit_paid) noteParts.push(`Deposit paid (tenant says): Rs ${clean.deposit_paid}`);
    if (clean.deposit_utr) noteParts.push(`UTR: ${clean.deposit_utr}`);
    if (clean.notes) noteParts.push(clean.notes);
    const note = noteParts.join('. ').slice(0, 500) || null;

    if (!tenant) {
      const cols = { name: clean.full_name, phone: clean.mobile, notes: note, onboarded_form_id: form.id, ...patch };
      const keys = Object.keys(cols);
      const publicId = newPublicId();
      const [ins] = await conn.query(
        `INSERT INTO \`tenant\` (\`public_id\`, \`owner_account_id\`, ${keys.map((c) => `\`${c}\``).join(', ')}, \`onboarded_at\`) VALUES (?, ?, ${keys.map(() => '?').join(', ')}, UTC_TIMESTAMP())`,
        [publicId, ownerId, ...keys.map((c) => cols[c])]
      );
      const [[row]] = await conn.query('SELECT * FROM `tenant` WHERE `id` = ?', [ins.insertId]);
      tenant = row; created = true;
    } else {
      // A match is never overwritten: only columns that are still empty are filled, and an archived tenant stays archived.
      const fill = {};
      for (const [col, val] of Object.entries(patch)) if (tenant[col] === null || tenant[col] === undefined || tenant[col] === '') fill[col] = val;
      if (note && !tenant.notes) fill.notes = note;
      const keys = Object.keys(fill);
      if (keys.length > 0) await conn.query(`UPDATE \`tenant\` SET ${keys.map((c) => `\`${c}\` = ?`).join(', ')} WHERE \`id\` = ?`, [...keys.map((c) => fill[c]), tenant.id]);
      outcome = 'existing_tenant';
    }

    const [[prop]] = await conn.query('SELECT `public_id` FROM `property` WHERE `id` = ?', [form.property_id]);
    const stay = clean.unit ? { unit_label: null, move_in_date: clean.move_in_date || null, rent_rupees: included.get('agreed_rent') ? included.get('agreed_rent').value : null } : null;
    let tenancyInternal = null;
    if (clean.unit) {
      const unit = await resolveUnit(conn, form, clean.unit);
      if (!unit) throw propError(400, 'That room or bed is no longer free. Please choose another.');
      stay.unit_label = unit.label;
      stay.unit_id = unit.bedPublic || unit.roomPublic;
      const [[open]] = await conn.query("SELECT COUNT(*) AS c FROM `tenancy` WHERE `tenant_id` = ? AND `status` = 'active'", [tenant.id]);
      if (unit.joinTenancyId) {
        // Someone already holds this whole unit. The person waits in the host's queue (pending_stay) until the host confirms: nothing is added to the flat here.
        stay.shared_unit = true;
      } else if (created && clean.move_in_date && Number(open.c) === 0) {
        tenancyInternal = { unit, start: clean.move_in_date };
      }
    }
    return { tenant, created, outcome, stay, propPublic: prop.public_id, tenancyInternal, clean };
    });
  } catch (err) {
    // Two sends of the same number at the same moment: the second one meets the unique phone key.
    if (isDuplicate(err)) throw propError(409, 'This form was already submitted with this number. It can not be changed here: ask your host.');
    throw err;
  }

  // The stay is made after the tenant is saved, with the normal tenancy code (its own transaction). Anything wrong keeps the tenant and the request.
  let tenancyPublic = null; let tenancyId = null; let outcome = done.outcome;
  const ctx = { ownerAccountId: ownerId, actorUserId: null, actorRole: 'public_form', ip: meta && meta.ip ? String(meta.ip).slice(0, 45) : null, userAgent: meta && meta.userAgent ? String(meta.userAgent).slice(0, 255) : null, requestId: meta && meta.requestId ? meta.requestId : null };
  if (done.tenancyInternal) {
    const tenanciesSvc = require('../tenancy/tenancies.service');
    const { unit, start } = done.tenancyInternal;
    const base = { tenant_id: done.tenant.public_id, room_id: unit.roomPublic, ...(unit.bedPublic ? { bed_id: unit.bedPublic } : {}), start_date: start };
    const fixed = done.stay.rent_rupees ? { rent_paise: done.stay.rent_rupees * 100 } : {};
    try {
      let made;
      try { made = await tenanciesSvc.createTenancy(ownerId, { ...base, ...fixed }, ctx); } catch (err) {
        // No suggested due day on the rate card: fall back to the move in day (1 to 28) instead of refusing the person.
        if (!(err && /due_day is required/.test(String(err.publicMessage || err.message)))) throw err;
        made = await tenanciesSvc.createTenancy(ownerId, { ...base, ...fixed, due_day: Math.min(28, Number(start.slice(8, 10)) || 1) }, ctx);
      }
      tenancyPublic = made.tenancy.public_id;
      outcome = 'stay_created';
      const [[ty]] = await pool.query('SELECT `id` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [tenancyPublic, ownerId]);
      tenancyId = ty ? ty.id : null;
    } catch (_e) {
      outcome = 'pending_stay';
    }
  }

  const reference = await newReference(pool);
  const payload = { answers: done.clean, stay: done.stay, extra: { deposit_paid_rupees: done.clean.deposit_paid || null, deposit_utr: done.clean.deposit_utr || null } };
  delete payload.answers.id_number; // already cut to the last 4 digits under id_last4, never copied whole
  const submissionPublic = newPublicId();
  await pool.query(
    'INSERT INTO `onboarding_submission` (`public_id`, `reference`, `form_id`, `account_id`, `tenant_id`, `tenancy_id`, `outcome`, `submitted_payload_json`, `ip_hash`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [submissionPublic, reference, form.id, ownerId, done.tenant.id, tenancyId, outcome, JSON.stringify(payload), ipHash]
  );
  await audit.record(ctx, {
    action: ACTIONS.ONBOARDING_SUBMIT, entityType: 'tenant', entityPublicId: done.tenant.public_id, propertyPublicId: done.propPublic,
    summary: `${audit.quote(done.tenant.name)} filled the onboarding form ${audit.quote(form.title)} (${outcome.replace('_', ' ')})`,
  }).catch(() => {});
  await notifications.notify(ownerId, {
    category: 'onboarding', title: `${done.tenant.name} joined via your form`,
    body: `${form.property_name}${done.stay && done.stay.unit_label ? ` · ${done.stay.unit_label}` : ''}${done.stay && done.stay.shared_unit ? ' · waiting for you to confirm the shared unit' : outcome === 'stay_created' ? ' · stay created' : outcome === 'pending_stay' ? ' · choose the stay' : ''}`,
    targetUrl: `/tenants/${done.tenant.public_id}`,
  });
  return { reference, property_name: form.property_name, status: 'received', locked: true };
}

// The host confirms a queued person into a shared whole unit: they become one more occupant of the tenancy that holds it. Until then they only wait.
async function confirmSharedUnit(owner, tenantPublicId, ctx) {
  return withTransaction(async (conn) => {
    const [[t]] = await conn.query('SELECT * FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [pathId(tenantPublicId, 'tenant'), owner]);
    if (!t) throw notFound('tenant');
    const [[sub]] = await conn.query('SELECT `id`, `outcome`, `submitted_payload_json` FROM `onboarding_submission` WHERE `account_id` = ? AND `tenant_id` = ? ORDER BY `id` DESC LIMIT 1 FOR UPDATE', [owner, t.id]);
    const payload = sub ? (parse(sub.submitted_payload_json) || {}) : {};
    const stay = payload.stay;
    if (!sub || !stay || !stay.shared_unit || !isUuid(stay.unit_id)) throw propError(409, 'this person is not waiting for a shared unit');
    if (sub.outcome === 'stay_created') throw propError(409, 'this person is already confirmed');
    const [[mine]] = await conn.query("SELECT COUNT(*) AS c FROM `tenancy` WHERE `tenant_id` = ? AND `status` = 'active'", [t.id]);
    if (Number(mine.c) > 0) throw propError(409, 'this person already has a stay');
    const [[room]] = await conn.query('SELECT `id`, `name` FROM `room` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [stay.unit_id, owner]);
    if (!room) throw notFound('unit');
    const [[ty]] = await conn.query("SELECT `id`, `public_id` FROM `tenancy` WHERE `owner_account_id` = ? AND `room_id` = ? AND `bed_id` IS NULL AND `status` = 'active' ORDER BY `id` LIMIT 1 FOR UPDATE", [owner, room.id]);
    if (!ty) throw propError(409, `nobody holds ${room.name} now, so assign it to this person as a normal stay`);
    const [[cnt]] = await conn.query('SELECT COUNT(*) AS c FROM `tenancy_occupant` WHERE `tenancy_id` = ?', [ty.id]);
    if (1 + Number(cnt.c) >= MAX_PEOPLE_IN_UNIT) throw propError(409, `${room.name} already has ${MAX_PEOPLE_IN_UNIT} people`);
    const [[dup]] = await conn.query('SELECT 1 AS x FROM `tenancy_occupant` WHERE `tenancy_id` = ? AND `phone` = ? LIMIT 1', [ty.id, t.phone]);
    if (!dup) await conn.query(
      'INSERT INTO `tenancy_occupant` (`public_id`, `owner_account_id`, `tenancy_id`, `name`, `relation`, `id_last4`, `phone`) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [newPublicId(), owner, ty.id, String(t.name).slice(0, 120), 'Flatmate', t.id_last4 || null, t.phone || null]
    );
    await conn.query("UPDATE `onboarding_submission` SET `outcome` = 'stay_created', `tenancy_id` = ? WHERE `id` = ?", [ty.id, sub.id]);
    await audit.record(ctx, { action: ACTIONS.TENANCY_UPDATE, entityType: 'tenancy', entityPublicId: ty.public_id, summary: `Confirmed ${audit.quote(t.name)} into ${audit.quote(room.name)} from the onboarding queue` }, conn);
    return { confirmed: true, unit: room.name };
  });
}

module.exports = { confirmSharedUnit, list, get, create, update, remove, listSubmissions, reviewByTenantPublicId, reviewOf, publicForm, submit, catalogFor: catalog.catalogFor, defaultConfig: catalog.defaultConfig, linkOf };
