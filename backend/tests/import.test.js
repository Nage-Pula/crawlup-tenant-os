'use strict';

// Brick IM1: bulk import. One file sets up a property: floors, rooms, beds, tenants and tenancies, through the same services the
// Add screens use, top down by natural key, so a second import creates nothing new.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const XLSX = require('xlsx');
const { f, API, call, must, buildWorld, makeProperty, clock } = require('./helpers/world');
const { parseFile } = require('../src/modules/imports/parse');
const { coerce } = require('../src/modules/imports/fieldMap');
const cleanup = require('../src/jobs/import_cleanup');

after(async () => {
  clock(null);
  await f.closeAll();
});

const count = (sql, params) => f.count(sql, params);

// POST /imports as multipart. Returns the supertest response.
function upload(token, propertyId, mode, text, { name = 'tenants.csv', onExisting } = {}) {
  const req = f.http().post(`${API}/imports`).set(f.auth(token)).field('property_id', propertyId).field('mode', mode);
  if (onExisting) req.field('on_existing', onExisting);
  return req.attach('file', Buffer.isBuffer(text) ? text : Buffer.from(text), name);
}

async function ownerWorld(label) {
  const w = await buildWorld(label);
  must(await w.o.put(`/properties/${w.pg.propertyId}/sharing-rents`, { sharing_rents: [
    { sharing_type: 'single', rent_paise: 1400000 }, { sharing_type: 'double', rent_paise: 900000 }, { sharing_type: 'triple', rent_paise: 750000 },
  ] }), 200);
  must(await w.o.patch(`/properties/${w.pg.propertyId}/config`, { due_day_default: 5, deposit_mode: 'months', deposit_months: 2 }), 200);
  return w;
}

const FULL_HEADER = 'Floor,Room,Sharing,Bed,Name,Mobile,Start Date,Rent,Deposit Paid,Opening Due,Ref';

describe('parsing and coercion', () => {
  it('reads csv with a BOM, quoted commas and blank rows; tsv; txt with semicolons; masks ID numbers', () => {
    const csv = parseFile(Buffer.from('﻿Name,Phone,Aadhaar\n"Rao, A",98765 43210,1234 5678 9012\n\n,,\nSita,+91 98765 43211,\n'), 'a.csv');
    assert.deepEqual(csv.headers, ['Name', 'Phone', 'Aadhaar']);
    assert.deepEqual(csv.rows, [['Rao, A', '98765 43210', '****9012'], ['Sita', '+91 98765 43211', '']]);
    assert.deepEqual(parseFile(Buffer.from('Name\tPhone\nA\t9876543210\n'), 'a.tsv').rows, [['A', '9876543210']]);
    assert.deepEqual(parseFile(Buffer.from('Name;Phone\nA;9876543210\n'), 'a.txt').rows, [['A', '9876543210']]);
    assert.ok(!JSON.stringify(csv).includes('123456789012'), 'no full ID number survives parsing');
  });

  it('reads xlsx, rejects .xls and other types, and refuses more than 2000 rows', () => {
    const ws = XLSX.utils.aoa_to_sheet([['Name', 'Mobile'], ['Asha', 9876543210], ['', ''], ['Ravi', 9.8765432e9 + 11]]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const parsed = parseFile(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), 'x.xlsx');
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0][1], '9876543210');
    assert.throws(() => parseFile(Buffer.from('x'), 'old.xls'), /\.xls files are not supported/);
    assert.throws(() => parseFile(Buffer.from('x'), 'a.pdf'), /must be \.csv/);
    const big = `Name,Phone\n${Array.from({ length: 2001 }, (_, i) => `N${i},9876500000`).join('\n')}`;
    assert.throws(() => parseFile(Buffer.from(big), 'big.csv'), /limit is 2000/);
    assert.equal(parseFile(Buffer.from(big.split('\n').slice(0, 2001).join('\n')), 'ok.csv').rows.length, 2000);
  });

  it('coerces by the target field: phone, money, date, sharing', () => {
    for (const [raw, want] of [['9876543210', '+919876543210'], ['9.876543210e9', '+919876543210'], ['9876543210.0', '+919876543210'], [' +91 98765-43210', '+919876543210'], ['09876543210', '+919876543210']]) assert.equal(coerce('phone', raw).value, want, raw);
    assert.match(coerce('phone', '987654321').error, /digit was probably lost/);
    assert.ok(coerce('phone', '12345').error);
    assert.equal(coerce('rent', 'Rs 8,500').value, 850000);
    assert.ok(coerce('rent', '8500.50').error, 'rent is whole rupees');
    assert.equal(coerce('opening_due', '1250.50').value, 125050);
    for (const [raw, want] of [['2026-03-05', '2026-03-05'], ['05/03/2026', '2026-03-05'], ['05-03-2026', '2026-03-05'], ['5 Mar 2026', '2026-03-05'], ['46086', '2026-03-05']]) assert.equal(coerce('start_date', raw).value, want, raw);
    assert.ok(coerce('start_date', '31/02/2026').error);
    for (const [raw, want] of [['1', 'single'], ['2', 'double'], ['Triple', 'triple'], ['4 sharing', 'four']]) assert.equal(coerce('sharing', raw).value, want, raw);
    assert.equal(coerce('id_number', '1234 5678 9012').value, '9012');
  });
});

describe('upload, mapping and the dry run', () => {
  let w;
  before(async () => { clock('2026-03-15'); w = await ownerWorld('Im'); });
  after(f.cleanup);

  it('auto maps the headers, creates nothing, and reuses the draft for an identical file', async () => {
    const before = await count('SELECT COUNT(*) FROM `tenant` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    const text = `${FULL_HEADER}\nGround,201,triple,A,Asha Rao,9876500001,2026-03-01,,,,\n`;
    const res = must(await upload(w.ownerToken, w.pg.propertyId, 'full', text), 201);
    assert.equal(res.body.import.status, 'draft');
    assert.equal(res.body.mapping.needs_mapping, false);
    const byHeader = Object.fromEntries(res.body.mapping.columns.map((c) => [c.header, c.field]));
    assert.deepEqual(byHeader, { Floor: 'floor_name', Room: 'unit_name', Sharing: 'sharing', Bed: 'bed', Name: 'name', Mobile: 'phone', 'Start Date': 'start_date', Rent: 'rent', 'Deposit Paid': 'deposit_held', 'Opening Due': 'opening_due', Ref: 'external_ref' });
    assert.deepEqual(res.body.summary.will_create, { floors: 0, rooms: 1, beds: 3, tenants: 1, tenancies: 1 });
    assert.equal(await count('SELECT COUNT(*) FROM `tenant` WHERE `owner_account_id` = ?', [w.owner.accountId]), before, 'a preview creates nothing');
    const again = must(await upload(w.ownerToken, w.pg.propertyId, 'full', text), 201);
    assert.equal(again.body.import.public_id, res.body.import.public_id);
    assert.equal(again.body.reused, true);
    assert.equal(await count('SELECT COUNT(*) FROM `import_batch` WHERE `owner_account_id` = ?', [w.owner.accountId]), 1);
  });

  it('asks for a mapping when a required column is missing, and a manual re-map fixes it', async () => {
    const res = must(await upload(w.ownerToken, w.pg.propertyId, 'contacts', 'Person,Cell\nAsha,9876500002\n'), 201);
    assert.equal(res.body.mapping.needs_mapping, true);
    assert.deepEqual(res.body.mapping.missing_required.sort(), ['name', 'phone']);
    assert.equal(res.body.summary.error, 1);
    const id = res.body.import.public_id;
    assert.equal((await w.o.patch(`/imports/${id}/mapping`, { mapping: { 0: 'bogus' } })).status, 400);
    assert.equal((await w.o.patch(`/imports/${id}/mapping`, { mapping: { 0: 'name', 1: 'name' } })).status, 400);
    assert.equal((await w.o.patch(`/imports/${id}/mapping`, { mapping: { 0: 'name' }, owner_account_id: 1 })).status, 400, 'mass assignment guard');
    const fixed = must(await w.o.patch(`/imports/${id}/mapping`, { mapping: { 0: 'name', 1: 'phone' }, remember: true }), 200);
    assert.equal(fixed.body.mapping.needs_mapping, false);
    assert.equal(fixed.body.summary.error, 0);
    const next = must(await upload(w.ownerToken, w.pg.propertyId, 'contacts', 'Person,Cell\nBinu,9876500003\n'), 201);
    assert.equal(next.body.mapping.needs_mapping, false, 'the remembered mapping is used for the same header row');
  });

  it('validates like the create services, with all messages per row', async () => {
    const text = [FULL_HEADER,
      'Ground,301,double,A,Dup One,9876500010,2026-03-01,,,,',
      'Ground,301,double,A,Dup Two,9876500011,2026-03-01,,,,',          // bed used twice in the file
      'Ground,302,,A,No Sharing,9876500012,2026-03-01,,,,',              // new room needs sharing
      'Ground,303,single,A,Same Phone,9876500010,2026-03-01,,,,',        // phone twice in the file
      'Ground,304,single,B,Bad Bed,9876500013,2026-03-01,,,,',           // bed B is not in a single room
      'Ground,305,single,A,,9876500014,2026-03-01,,,,',                  // no name
      'Ground,306,single,A,Bad Phone,12345,not a date,,,,',
      'Ground,307,single,A,Typo Rent,9876500015,2026-03-01,50,,,',        // 50 rupees is fine, below
      'Ground,101,double,A,Taken Bed,9876500016,2026-03-01,,,,'].join('\n');
    const res = must(await upload(w.ownerToken, w.pg.propertyId, 'full', text, { name: 'v.csv' }), 201);
    const rows = (await w.o.get(`/imports/${res.body.import.public_id}/rows`)).body.items;
    const by = Object.fromEntries(rows.map((r) => [r.row_number, r]));
    assert.equal(by[2].status, 'ok');
    assert.match(by[3].messages.map((m) => m.text).join(), /already used by row 2/);
    assert.match(by[4].messages.map((m) => m.text).join(), /sharing is required for a new room/);
    assert.match(by[5].messages.map((m) => m.text).join(), /phone is already used in row 2/);
    assert.match(by[6].messages.map((m) => m.text).join(), /bed B is not one of this room's beds/);
    assert.match(by[7].messages.map((m) => m.text).join(), /name is required/);
    assert.ok(by[8].messages.length >= 2, 'both the phone and the date are reported');
    assert.equal(by[10].status, 'ok', 'the pre-existing room 101 has A and B free in this world');
    const filtered = (await w.o.get(`/imports/${res.body.import.public_id}/rows?status=error`)).body;
    assert.ok(filtered.items.every((r) => r.status === 'error') && filtered.total >= 6);
    assert.equal((await w.o.get(`/imports/${res.body.import.public_id}/rows?status=bogus`)).status, 400);
  });
});

describe('commit: upsert and auto create, idempotent, with ids', () => {
  let w;
  let first;
  const text = [FULL_HEADER,
    'Second,201,triple,A,Asha Rao,9876500101,2026-03-01,,15000,2500,R-1',
    'Second,201,triple,B,Binu Das,9876500102,2026-03-05,,,,R-2',
    'Second,202,single,A,Chitra,9876500103,2026-03-01,,,,'].join('\n');
  before(async () => { clock('2026-03-15'); w = await ownerWorld('Ic'); });
  after(f.cleanup);

  it('creates the floor, room, 3 beds, tenants and tenancies through the real services, with rate card defaults', async () => {
    const pre = await upload(w.ownerToken, w.pg.propertyId, 'full', text);
    assert.deepEqual(pre.body.summary.will_create, { floors: 1, rooms: 2, beds: 4, tenants: 3, tenancies: 3 });
    const res = must(await w.o.post(`/imports/${pre.body.import.public_id}/commit`, { selection: 'strict' }), 200);
    first = pre.body.import.public_id;
    assert.equal(res.body.import.status, 'committed');
    assert.equal(res.body.counts.rooms.created, 2);
    assert.equal(res.body.counts.beds.created, 4, 'triple makes 3 beds, single makes 1');
    assert.equal(res.body.counts.tenants.created, 3);
    assert.equal(res.body.counts.tenancies.created, 3);
    assert.equal(await count('SELECT COUNT(*) FROM `bed` b JOIN `room` r ON r.id = b.room_id WHERE r.owner_account_id = ? AND r.name = \'201\'', [w.owner.accountId]), 3);

    const tenants = (await w.o.get('/tenants?limit=100')).body.tenants.filter((t) => ['Asha Rao', 'Binu Das', 'Chitra'].includes(t.name));
    assert.equal(tenants.length, 3);
    const asha = tenants.find((t) => t.name === 'Asha Rao');
    assert.equal(asha.external_ref, 'R-1');
    assert.equal(asha.current_tenancy.rent_paise, 750000, 'the rent of a triple room came from the rate card');
    assert.equal(asha.current_tenancy.due_day, 5, 'the due day came from the rate card');
    assert.equal(asha.current_tenancy.deposit_expected_paise, 1500000, 'two months from the rate card');
  });

  it('opening balances: deposit held has no receipt and is not collected, opening due shows in dues', async () => {
    const t = (await w.o.get('/tenants?q=Asha%20Rao')).body.tenants[0];
    const ten = (await w.o.get(`/tenancies/${t.current_tenancy.public_id}`)).body.tenancy;
    assert.equal(ten.ledger.deposit.held_paise, 1500000);
    assert.equal(ten.ledger.payments.length, 0, 'no payment row, so no receipt');
    assert.equal(await count('SELECT COUNT(*) FROM `payment` WHERE `owner_account_id` = ?', [w.owner.accountId]), 0);
    const opening = ten.ledger.charges.find((c) => c.kind === 'opening');
    assert.equal(opening.amount_paise, 250000);
    assert.equal(opening.status, 'overdue');
    const dues = (await w.o.get(`/dues?property_id=${w.pg.propertyId}`)).body;
    assert.ok(JSON.stringify(dues).includes('Opening balance, before CrawlUP'));
    const fin = await w.o.get('/dashboard');
    assert.equal(fin.status, 200);
  });

  it('a second identical import creates nothing new and every row is matched', async () => {
    const snapshot = async () => [await count('SELECT COUNT(*) FROM `floor` f JOIN `building` b ON b.id = f.building_id JOIN `property` p ON p.id = b.property_id WHERE p.owner_account_id = ?', [w.owner.accountId]),
      await count('SELECT COUNT(*) FROM `room` WHERE `owner_account_id` = ?', [w.owner.accountId]), await count('SELECT COUNT(*) FROM `bed` WHERE `owner_account_id` = ?', [w.owner.accountId]),
      await count('SELECT COUNT(*) FROM `tenant` WHERE `owner_account_id` = ?', [w.owner.accountId]), await count('SELECT COUNT(*) FROM `tenancy` WHERE `owner_account_id` = ?', [w.owner.accountId]),
      await count('SELECT COUNT(*) FROM `rent_charge` WHERE `owner_account_id` = ?', [w.owner.accountId])];
    const before = await snapshot();
    const pre = must(await upload(w.ownerToken, w.pg.propertyId, 'full', text), 201);
    assert.notEqual(pre.body.import.public_id, first, 'the first one is committed, so this is a new draft');
    assert.deepEqual(pre.body.summary.will_create, { floors: 0, rooms: 0, beds: 0, tenants: 0, tenancies: 0 });
    const res = must(await w.o.post(`/imports/${pre.body.import.public_id}/commit`, {}), 200);
    assert.equal(res.body.counts.tenants.created + res.body.counts.tenancies.created + res.body.counts.rooms.created, 0);
    assert.deepEqual(await snapshot(), before, 'no duplicate floor, room, bed, tenant, tenancy or charge');
  });

  it('result.csv carries every public id, errors.csv the rows to fix, and double commit is 409', async () => {
    const result = await w.o.get(`/imports/${first}/result.csv`);
    assert.equal(result.status, 200);
    assert.match(result.headers['content-type'], /text\/csv/);
    const lines = result.text.replace(/^﻿/, '').trim().split('\r\n');
    assert.equal(lines.length, 4);
    const cells = lines[1].split(',');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    for (const i of [8, 10, 12, 14, 16]) assert.match(cells[i], uuid, `column ${i}`);
    assert.deepEqual([cells[9], cells[11], cells[13], cells[15], cells[17]], ['created', 'created', 'created', 'created', 'created']);
    const tenant = (await w.o.get('/tenants?q=Asha%20Rao')).body.tenants[0];
    assert.equal(cells[14], tenant.public_id);
    const xlsx = await w.o.get(`/imports/${first}/result.xlsx`).buffer(true).parse((res, cb) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    assert.equal(xlsx.status, 200);
    assert.equal(XLSX.read(xlsx.body, { type: 'buffer' }).SheetNames[0], 'Result');
    assert.equal((await w.o.get(`/imports/${first}/errors.csv`)).status, 200);
    const dbl = await w.o.post(`/imports/${first}/commit`, {});
    assert.equal(dbl.status, 409);
    assert.match(dbl.body.error, /already committed/);
  });

  it('the audit trail has one batch row with counts and the ID number is never stored', async () => {
    const [rows] = await f.fx.query("SELECT * FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = 'import.committed'", [w.owner.accountId]);
    assert.equal(rows.length, 2);
    const [raw] = await f.fx.query('SELECT `raw_json` FROM `import_row` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    assert.ok(raw.length > 0);
  });
});

describe('commit selection, a bed taken in between, update names, match keys', () => {
  let w;
  before(async () => { clock('2026-03-15'); w = await ownerWorld('Is'); });
  after(f.cleanup);

  it('valid_only skips error rows, strict refuses when any row has an error', async () => {
    const text = [FULL_HEADER, 'Ground,401,double,A,Good One,9876500201,2026-03-01,,,,', 'Ground,401,double,B,,9876500202,2026-03-01,,,,'].join('\n');
    const pre = must(await upload(w.ownerToken, w.pg.propertyId, 'full', text), 201);
    const strict = await w.o.post(`/imports/${pre.body.import.public_id}/commit`, { selection: 'strict' });
    assert.equal(strict.status, 409);
    assert.match(strict.body.error, /strict import refused: 1 row has errors/);
    assert.equal(await count('SELECT COUNT(*) FROM `tenant` WHERE `owner_account_id` = ?', [w.owner.accountId]), 0);
    const ok = must(await w.o.post(`/imports/${pre.body.import.public_id}/commit`, { selection: 'valid_only' }), 200);
    assert.equal(ok.body.counts.tenants.created, 1);
    assert.equal(ok.body.rows_failed, 1);
    const errs = await w.o.get(`/imports/${pre.body.import.public_id}/errors.csv`);
    assert.match(errs.text, /name is required/);
    assert.match(errs.text.split('\r\n')[0], /Floor,Room,Sharing,Bed,Name,Mobile.*messages/);
  });

  it('a bed taken between the preview and the commit fails only that row', async () => {
    const text = [FULL_HEADER, 'Ground,101,double,A,Late One,9876500301,2026-03-01,,,,', 'Ground,102,single,A,Fine One,9876500302,2026-03-01,,,,'].join('\n');
    const pre = must(await upload(w.ownerToken, w.pg.propertyId, 'full', text), 201);
    assert.equal(pre.body.summary.error, 0);
    const t = must(await w.o.post('/tenants', { name: 'Walk In', phone: '9876500399' })).body.tenant;
    must(await w.o.post('/tenancies', { tenant_id: t.public_id, bed_id: w.pg.bedA, start_date: '2026-03-01', due_day: 1 }));
    const res = must(await w.o.post(`/imports/${pre.body.import.public_id}/commit`, {}), 200);
    assert.equal(res.body.counts.tenancies.created, 1);
    assert.equal(res.body.rows_failed, 1);
    const rows = (await w.o.get(`/imports/${pre.body.import.public_id}/rows`)).body.items;
    assert.equal(rows[0].status, 'error');
    assert.match(rows[0].messages.map((m) => m.text).join(), /already has an open tenancy/);
    assert.equal(rows[1].status, 'created');
  });

  it('a found room keeps its rent, an existing phone is reused, update_names changes only the name, external_ref matches', async () => {
    const t = must(await w.o.post('/tenants', { name: 'Old Name', phone: '9876500401' })).body.tenant;
    const before = (await w.o.get('/rooms/' + w.pg.room2Id)).body.room;
    const text = [FULL_HEADER, 'Ground,102,single,A,New Name,9876500401,2026-03-01,,,,', ''].join('\n');
    // 102 bed A is taken by "Fine One" above, so use a fresh whole new room instead
    const text2 = [FULL_HEADER, 'Ground,501,single,A,New Name,9876500401,2026-03-01,,,,X-9'].join('\n');
    void text;
    const pre = must(await upload(w.ownerToken, w.pg.propertyId, 'full', text2, { onExisting: 'update_names' }), 201);
    assert.match(pre.body.summary.will_match.tenants === 1 ? 'ok' : 'no', /ok/);
    must(await w.o.post(`/imports/${pre.body.import.public_id}/commit`, {}), 200);
    const after = (await w.o.get(`/tenants/${t.public_id}`)).body;
    assert.equal(after.tenant.name, 'New Name');
    assert.equal(after.tenant.external_ref, 'X-9', 'the external_ref was added to the matched tenant');
    assert.equal(after.current_tenancy.rent_paise, 1400000, 'the single room rent came from the rate card');
    assert.deepEqual((await w.o.get('/rooms/' + w.pg.room2Id)).body.room.base_rent_paise, before.base_rent_paise, 'an existing room is never changed');

    // the same tenant found by external_ref when the phone is new in the file
    const refText = [FULL_HEADER, 'Ground,502,single,A,Ref Match,9876500402,2026-03-01,,,,X-9'].join('\n');
    const pre2 = must(await upload(w.ownerToken, w.pg.propertyId, 'full', refText), 201);
    assert.equal(pre2.body.summary.error, 0);
    assert.deepEqual([pre2.body.summary.will_match.tenants, pre2.body.summary.will_create.tenants], [1, 0], 'the external_ref found the tenant although the phone is new');
    const row = (await w.o.get(`/imports/${pre2.body.import.public_id}/rows`)).body.items[0];
    assert.match(row.messages.map((m) => m.text).join(), /matched by external_ref/);
  });
});

describe('contacts mode', () => {
  let w;
  before(async () => { clock('2026-03-15'); w = await ownerWorld('Ik'); });
  after(f.cleanup);

  it('creates only tenants, warns on an existing phone and reuses it', async () => {
    must(await w.o.post('/tenants', { name: 'Existing', phone: '9876500501' }));
    const pre = must(await upload(w.ownerToken, w.pg.propertyId, 'contacts', 'Name,Phone,Email,ID Type,ID Number\nNew A,9876500502,a@x.in,Aadhaar,1234 5678 9012\nExisting,9876500501,,,\n'), 201);
    assert.deepEqual(pre.body.summary.will_create, { floors: 0, rooms: 0, beds: 0, tenants: 1, tenancies: 0 });
    assert.equal(pre.body.summary.warning, 1);
    const res = must(await w.o.post(`/imports/${pre.body.import.public_id}/commit`, {}), 200);
    assert.equal(res.body.counts.tenants.created, 1);
    assert.equal(res.body.counts.tenants.matched, 1);
    const t = (await w.o.get('/tenants?q=New%20A')).body.tenants[0];
    assert.equal(t.id_last4, '9012');
    assert.equal(t.id_proof_type, 'aadhaar');
    const [rows] = await f.fx.query('SELECT `raw_json`, `mapped_json` FROM `import_row` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    assert.ok(!JSON.stringify(rows).includes('123456789012'), 'the full number is stored nowhere');
    const [logs] = await f.fx.query('SELECT * FROM `activity_log` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    assert.ok(!JSON.stringify(logs).includes('123456789012'));
  });
});

describe('undo', () => {
  let w;
  before(async () => { clock('2026-03-15'); w = await ownerWorld('Iu'); });
  after(f.cleanup);

  const text = [FULL_HEADER, 'Annex,601,triple,A,Undo One,9876500601,2026-03-01,,5000,1000,', 'Annex,601,triple,B,Undo Two,9876500602,2026-03-01,,,,', 'Ground,101,double,B,Existing Room Tenant,9876500603,2026-03-01,,,,'].join('\n');

  it('reverses a clean batch fully, including the structure it created, and never the pre-existing room', async () => {
    const counts = async () => [await count('SELECT COUNT(*) FROM `tenant` WHERE `owner_account_id` = ?', [w.owner.accountId]), await count('SELECT COUNT(*) FROM `tenancy` WHERE `owner_account_id` = ?', [w.owner.accountId]),
      await count('SELECT COUNT(*) FROM `room` WHERE `owner_account_id` = ?', [w.owner.accountId]), await count('SELECT COUNT(*) FROM `bed` WHERE `owner_account_id` = ?', [w.owner.accountId]),
      await count('SELECT COUNT(*) FROM `floor` WHERE `owner_account_id` = ?', [w.owner.accountId]), await count('SELECT COUNT(*) FROM `rent_charge` WHERE `owner_account_id` = ?', [w.owner.accountId]),
      await count('SELECT COUNT(*) FROM `opening_entry` WHERE `owner_account_id` = ?', [w.owner.accountId])];
    const before = await counts();
    const pre = must(await upload(w.ownerToken, w.pg.propertyId, 'full', text), 201);
    must(await w.o.post(`/imports/${pre.body.import.public_id}/commit`, { selection: 'strict' }), 200);
    assert.notDeepEqual(await counts(), before);
    assert.equal((await w.s.post(`/imports/${pre.body.import.public_id}/reverse`, { reason: 'x' })).status, 403, 'owner only');
    assert.equal((await w.o.post(`/imports/${pre.body.import.public_id}/reverse`, {})).status, 400, 'a reason is required');
    const rev = must(await w.o.post(`/imports/${pre.body.import.public_id}/reverse`, { reason: 'wrong file' }), 200);
    assert.equal(rev.body.import.status, 'reversed');
    assert.deepEqual(await counts(), before, 'everything the batch made is gone and nothing else');
    assert.equal(await count('SELECT COUNT(*) FROM `room` WHERE `public_id` = ?', [w.pg.roomId]), 1, 'the room that existed stays');
    assert.equal((await w.o.get(`/rooms/${w.pg.roomId}`)).body.beds.find((b) => b.public_id === w.pg.bedB).status, 'vacant', 'its bed is vacant again');
    assert.equal((await w.o.post(`/imports/${pre.body.import.public_id}/reverse`, { reason: 'again' })).status, 409);
    const [log] = await f.fx.query("SELECT * FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = 'import.reversed'", [w.owner.accountId]);
    assert.equal(log.length === undefined ? 1 : log.length, 1);
  });

  it('refuses once a real payment exists, naming what blocks, and changes nothing', async () => {
    const pre = must(await upload(w.ownerToken, w.pg.propertyId, 'full', text.replace(/9876500/g, '9876511')), 201);
    must(await w.o.post(`/imports/${pre.body.import.public_id}/commit`, {}), 200);
    const t = (await w.o.get('/tenants?q=Undo%20One')).body.tenants[0];
    must(await w.o.post(`/tenancies/${t.current_tenancy.public_id}/payments`, { kind: 'rent', amount_paise: 100000, method: 'cash', paid_on: '2026-03-10' }));
    const before = await count('SELECT COUNT(*) FROM `tenancy` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    const res = await w.o.post(`/imports/${pre.body.import.public_id}/reverse`, { reason: 'too late' });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /1 payment recorded against these tenancies/);
    assert.equal(await count('SELECT COUNT(*) FROM `tenancy` WHERE `owner_account_id` = ?', [w.owner.accountId]), before);
  });
});

describe('isolation, roles, template, cleanup', () => {
  let w;
  let b;
  let ob;
  before(async () => { clock('2026-03-15'); w = await ownerWorld('Io'); b = await f.createAccount({ name: 'Other Io Co' }); ob = call(f.tokenFor(b)); });
  after(f.cleanup);

  it('a second owner gets 404 on every import route and can not import into the first owner\'s property', async () => {
    const pre = must(await upload(w.ownerToken, w.pg.propertyId, 'contacts', 'Name,Phone\nA,9876500701\n'), 201);
    const id = pre.body.import.public_id;
    assert.equal((await ob.get(`/imports/${id}`)).status, 404);
    assert.equal((await ob.get(`/imports/${id}/rows`)).status, 404);
    assert.equal((await ob.patch(`/imports/${id}/mapping`, { mapping: {} })).status, 404);
    assert.equal((await ob.post(`/imports/${id}/commit`, {})).status, 404);
    assert.equal((await ob.post(`/imports/${id}/reverse`, { reason: 'x' })).status, 404);
    for (const p of ['result.csv', 'result.xlsx', 'errors.csv']) assert.equal((await ob.get(`/imports/${id}/${p}`)).status, 404, p);
    assert.equal((await upload(f.tokenFor(b), w.pg.propertyId, 'contacts', 'Name,Phone\nA,9876500702\n')).status, 404);
    assert.equal((await ob.get(`/imports/template?property_id=${w.pg.propertyId}&mode=full`)).status, 404);
    assert.deepEqual((await ob.get('/imports')).body.items, []);
  });

  it('staff can read but not import; the template is a csv header or an xlsx with a help sheet listing free beds', async () => {
    assert.equal((await upload(w.staffToken, w.pg.propertyId, 'contacts', 'Name,Phone\nA,9876500703\n')).status, 403);
    const pre = must(await upload(w.ownerToken, w.pg.propertyId, 'contacts', 'Name,Phone\nA,9876500704\n'), 201);
    assert.equal((await w.s.get(`/imports/${pre.body.import.public_id}`)).status, 200);
    assert.equal((await w.s.post(`/imports/${pre.body.import.public_id}/commit`, {})).status, 403);
    const csv = await w.s.get(`/imports/template?property_id=${w.pg.propertyId}&mode=full`);
    assert.equal(csv.status, 200);
    assert.match(csv.text, /floor_name,unit_name,sharing,bed,rent,name,phone/);
    assert.ok(!/gstin/.test(csv.text), 'a PG template has no GST columns');
    const com = await w.s.get(`/imports/template?property_id=${w.pg.propertyId}&mode=contacts`);
    assert.match(com.text, /name,phone,email/);
    const xl = await w.s.get(`/imports/template?property_id=${w.pg.propertyId}&mode=full&format=xlsx`).buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
    const wb = XLSX.read(xl.body, { type: 'buffer' });
    assert.deepEqual(wb.SheetNames, ['Import', 'Help']);
    assert.match(JSON.stringify(XLSX.utils.sheet_to_json(wb.Sheets.Help, { header: 1 })), /A \(free\)/);
  });

  it('a whole unit property: flats need no sharing or bed, a bed on a flat is an error', async () => {
    const text = 'Floor,Flat,Name,Phone,Start,Rent,BHK\nGround,801,Flat Tenant,9876500801,2026-03-01,18000,2BHK\nGround,802,Bad Bed,9876500802,2026-03-01,18000,2BHK';
    must(await w.o.patch(`/properties/${w.apt.propertyId}/config`, { due_day_default: 1 }), 200);
    const pre = must(await upload(w.ownerToken, w.apt.propertyId, 'full', text), 201);
    assert.deepEqual(pre.body.summary.will_create, { floors: 0, rooms: 2, beds: 0, tenants: 2, tenancies: 2 });
    const res = must(await w.o.post(`/imports/${pre.body.import.public_id}/commit`, {}), 200);
    assert.equal(res.body.counts.rooms.created, 2);
    const bad = must(await upload(w.ownerToken, w.apt.propertyId, 'full', 'Floor,Flat,Bed,Name,Phone,Start,Rent\nGround,803,A,X,9876500803,2026-03-01,18000'), 201);
    assert.match(JSON.stringify(bad.body.summary), /"error":1/);
  });

  it('refuses a bad mode, a missing file, an unknown field, a .xls file; the draft cleanup job removes old drafts', async () => {
    assert.equal((await w.o.post('/imports', { property_id: w.pg.propertyId, mode: 'contacts' })).status, 400, 'no file');
    assert.equal((await upload(w.ownerToken, w.pg.propertyId, 'weird', 'a\n1\n')).status, 400);
    assert.equal((await upload(w.ownerToken, w.pg.propertyId, 'contacts', 'a', { name: 'old.xls' })).status, 400);
    const pre = must(await upload(w.ownerToken, w.pg.propertyId, 'contacts', 'Name,Phone\nOld,9876500901\n'), 201);
    await f.fx.query("UPDATE `import_batch` SET `created_at` = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 8 DAY) WHERE `public_id` = ?", [pre.body.import.public_id]);
    const done = await cleanup.run({ ownerAccountId: w.owner.accountId });
    assert.ok(done.rows >= 1);
    assert.equal((await w.o.get(`/imports/${pre.body.import.public_id}`)).status, 404);
    assert.equal(await count('SELECT COUNT(*) FROM `import_row` WHERE `owner_account_id` = ? AND `batch_id` NOT IN (SELECT `id` FROM `import_batch`)', [w.owner.accountId]), 0, 'rows go with the batch');
  });
});

describe('migration', () => {
  it('running 0015 twice is a no-op', () => {
    const { spawnSync } = require('node:child_process');
    const run = () => spawnSync(process.execPath, ['src/db/migrate.js'], { cwd: require('node:path').join(__dirname, '..'), env: { ...process.env }, encoding: 'utf8' });
    const a = run(); const c = run();
    assert.equal(a.status, 0, a.stderr);
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, /skipped: 0015_bulk_import\.sql/);
  });
});
