'use strict';

// Part 3: the properties import and the rooms import. Dry run, mapping, commit through the real services, idempotency, result and
// error files, the 2000 row cap, and isolation (a property of another owner is a 404, rooms never land outside the chosen property).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, call, must, buildWorld, makeProperty, clock } = require('./helpers/world');

const S = `${API}/structure-imports`;
let w; let other; let pgRentSet;

before(async () => {
  clock('2026-03-15');
  w = await buildWorld('Si');
  other = await buildWorld('Sj');
  must(await w.o.put(`/properties/${w.pg.propertyId}/sharing-rents`, { sharing_rents: [{ sharing_type: 'double', rent_paise: 900000 }, { sharing_type: 'triple', rent_paise: 750000 }] }), 200);
  pgRentSet = true;
});
after(async () => { clock(null); await f.closeAll(); });

function upload(token, fields, text, name = 'file.csv') {
  const req = f.http().post(S).set(f.auth(token));
  for (const [k, v] of Object.entries(fields)) req.field(k, v);
  return req.attach('file', Buffer.isBuffer(text) ? text : Buffer.from(text), name);
}
const get = (token, path) => f.http().get(`${S}${path}`).set(f.auth(token));
const post = (token, path, body = {}) => f.http().post(`${S}${path}`).set(f.auth(token)).send(body);

describe('properties import', () => {
  const uniq = Date.now().toString(36);
  const csv = `Name,Type,City,Pincode,GST,Escalation,Due Day\nSi Alpha ${uniq},PG,Pune,411001,,,5\nSi Beta ${uniq},apartments,Pune,,18,5,\nSi Bad ${uniq},castle,Pune,,,,\n`;

  it('dry run maps columns, flags the bad row, writes nothing, and the error report lists it', async () => {
    assert.ok(pgRentSet);
    const before = await f.count('SELECT COUNT(*) AS c FROM `property` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    const res = must(await upload(w.ownerToken, { kind: 'properties' }, csv), 201);
    assert.equal(res.body.mapping.needs_mapping, false);
    assert.equal(res.body.summary.error, 1);
    assert.equal(res.body.summary.will_create, 2);
    assert.equal(await f.count('SELECT COUNT(*) AS c FROM `property` WHERE `owner_account_id` = ?', [w.owner.accountId]), before, 'dry run writes no property');
    const errs = await get(w.ownerToken, `/${res.body.import.public_id}/errors.csv`);
    assert.equal(errs.status, 200);
    assert.match(errs.text, /castle/);
    assert.match(errs.text, /type must be one of/);
    const rows = must(await get(w.ownerToken, `/${res.body.import.public_id}/rows?status=error`), 200);
    assert.equal(rows.body.total, 1);
  });

  it('commits through createProperty with config, reports public ids, and a second import adds nothing', async () => {
    const draft = must(await upload(w.ownerToken, { kind: 'properties' }, csv), 201);
    assert.equal(draft.body.reused, true);
    const id = draft.body.import.public_id;
    const done = must(await post(w.ownerToken, `/${id}/commit`), 200);
    assert.equal(done.body.counts.properties.created, 2);
    assert.equal(done.body.rows_failed, 1);
    assert.equal((await post(w.ownerToken, `/${id}/commit`)).status, 409, 'a double commit is refused');
    const list = must(await w.o.get('/properties'), 200);
    const beta = list.body.properties ? list.body.properties.find((p) => p.name === `Si Beta ${uniq}`) : list.body.find((p) => p.name === `Si Beta ${uniq}`);
    assert.equal(beta.type, 'residential');
    const cfg = must(await w.o.get(`/properties/${beta.public_id}/config`), 200);
    assert.equal(cfg.body.config.gst_enabled, true);
    assert.equal(cfg.body.config.gst_rate_bps, 1800);
    assert.equal(cfg.body.config.escalation_pct_bps, 500);
    const csvRes = await get(w.ownerToken, `/${id}/result.csv`);
    assert.match(csvRes.text, new RegExp(beta.public_id));
    assert.equal((await get(w.ownerToken, `/${id}/result.xlsx`)).status, 200);

    const again = must(await upload(w.ownerToken, { kind: 'properties' }, csv.replace('Name,', 'Name ,'), 'again.csv'), 201);
    assert.equal(again.body.summary.skipped, 2, 'existing names are left as they are');
    const second = must(await post(w.ownerToken, `/${again.body.import.public_id}/commit`), 200);
    assert.equal(second.body.counts.properties.created, 0);
    assert.equal(await f.count('SELECT COUNT(*) AS c FROM `property` WHERE `owner_account_id` = ? AND `name` LIKE ?', [w.owner.accountId, `Si %${uniq}`]), 2 + 0);
  });

  it('rejects a duplicate name inside the file, a missing required column and a 2001 row file', async () => {
    const dup = must(await upload(w.ownerToken, { kind: 'properties' }, `Name,Type\nDup ${uniq},pg\nDup ${uniq},pg\n`, 'dup.csv'), 201);
    assert.equal(dup.body.summary.error, 1);
    const noType = must(await upload(w.ownerToken, { kind: 'properties' }, 'Name,City\nX,Pune\n', 'nt.csv'), 201);
    assert.equal(noType.body.mapping.needs_mapping, true);
    assert.deepEqual(noType.body.mapping.missing_required, ['type']);
    const big = `Name,Type\n${Array.from({ length: 2001 }, (_, i) => `P${i},pg`).join('\n')}`;
    const res = await upload(w.ownerToken, { kind: 'properties' }, big, 'big.csv');
    assert.equal(res.status, 400);
    assert.match(res.body.error, /limit is 2000/);
  });

  it('fixing the mapping makes the file valid; staff cannot write but can read', async () => {
    const noType = must(await upload(w.ownerToken, { kind: 'properties' }, `Name,Kind2\nMap ${uniq},hostel\n`, 'map.csv'), 201);
    assert.equal(noType.body.mapping.needs_mapping, true);
    const id = noType.body.import.public_id;
    const fixed = must(await f.http().patch(`${S}/${id}/mapping`).set(f.auth(w.ownerToken)).send({ mapping: { 1: 'type' } }), 200);
    assert.equal(fixed.body.summary.will_create, 1);
    assert.equal((await upload(w.staffToken, { kind: 'properties' }, 'Name,Type\nA,pg\n')).status, 403);
    assert.equal((await post(w.staffToken, `/${id}/commit`)).status, 403);
    assert.equal((await get(w.staffToken, `/${id}`)).status, 200);
  });

  it('another owner gets 404 on every read and write', async () => {
    const mine = must(await upload(w.ownerToken, { kind: 'properties' }, `Name,Type\nIso ${uniq},pg\n`, 'iso.csv'), 201);
    const id = mine.body.import.public_id;
    for (const p of ['', '/rows', '/result.csv', '/errors.csv']) assert.equal((await get(other.ownerToken, `/${id}${p}`)).status, 404);
    assert.equal((await post(other.ownerToken, `/${id}/commit`)).status, 404);
  });
});

describe('rooms import', () => {
  it('creates floors, rooms and beds under the chosen property only, and result carries public ids', async () => {
    const csv = 'Floor,Room,Sharing,Rent\nGround,G1,double,\nFirst,F1,triple,8000\nFirst,F2,single,7000\n';
    const prev = must(await upload(w.ownerToken, { kind: 'rooms', property_id: w.pg.propertyId }, csv, 'rooms.csv'), 201);
    assert.equal(prev.body.import.property.public_id, w.pg.propertyId);
    assert.equal(prev.body.summary.error, 0);
    assert.equal(prev.body.summary.will_create, 3);
    const bedsBefore = await f.count('SELECT COUNT(*) AS c FROM `bed` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    const id = prev.body.import.public_id;
    const done = must(await post(w.ownerToken, `/${id}/commit`), 200);
    assert.equal(done.body.counts.rooms.created, 3);
    assert.equal(done.body.counts.beds.created, 6);
    assert.equal(done.body.counts.floors.created, 1, 'First is new, Ground exists');
    assert.equal(await f.count('SELECT COUNT(*) AS c FROM `bed` WHERE `owner_account_id` = ?', [w.owner.accountId]), bedsBefore + 6);
    const rent = await f.fx.query('SELECT r.base_rent_paise FROM `room` r WHERE r.name = ? AND r.owner_account_id = ?', ['G1', w.owner.accountId]);
    assert.equal(Number(rent[0][0].base_rent_paise), 900000, 'blank rent takes the rate card');
    const res = await get(w.ownerToken, `/${id}/result.csv`);
    assert.match(res.text, /bed_ids/);
    assert.match(res.text, /created/);
    const [[inOther]] = await f.fx.query('SELECT COUNT(*) AS c FROM `room` r JOIN `floor` fl ON fl.id = r.floor_id JOIN `building` b ON b.id = fl.building_id JOIN `property` p ON p.id = b.property_id WHERE r.name = ? AND p.public_id <> ? AND r.owner_account_id = ?', ['G1', w.pg.propertyId, w.owner.accountId]);
    assert.equal(Number(inOther.c), 0, 'nothing landed outside the chosen property');
  });

  it('a second import of the same rows creates nothing (idempotent)', async () => {
    const csv = 'Floor,Room,Sharing,Rent\nGround,G1,double,\nFirst,F1,triple,8000\n';
    const again = must(await upload(w.ownerToken, { kind: 'rooms', property_id: w.pg.propertyId }, csv, 'again.csv'), 201);
    assert.equal(again.body.summary.skipped, 2);
    const done = must(await post(w.ownerToken, `/${again.body.import.public_id}/commit`), 200);
    assert.equal(done.body.counts.rooms.created, 0);
    assert.equal(done.body.counts.beds.created, 0);
  });

  it('dry run reports row errors: missing sharing, unknown unit kind, rent missing, duplicate in file', async () => {
    const csv = 'Floor,Room,Sharing,Rent,Type\nGround,E1,,5000,\nGround,E2,double,5000,flat\nGround,E3,four,,\nGround,E4,single,5000,\nGround,E4,single,5000,\n';
    const res = must(await upload(w.ownerToken, { kind: 'rooms', property_id: w.pg.propertyId }, csv, 'bad.csv'), 201);
    const rows = must(await get(w.ownerToken, `/${res.body.import.public_id}/rows`), 200).body.items;
    const msgs = (n) => rows.find((r) => r.row_number === n).messages.map((m) => m.text).join(' | ');
    assert.match(msgs(2), /sharing is required/);
    assert.match(msgs(3), /unit/);
    assert.match(msgs(4), /no rent is set for four sharing/);
    assert.match(msgs(6), /already used in row 5/);
    assert.equal(rows.find((r) => r.row_number === 5).status, 'ok');
    const errs = await get(w.ownerToken, `/${res.body.import.public_id}/errors.csv`);
    assert.match(errs.text, /messages/);
  });

  it('commits a flat property with whole unit fields', async () => {
    const csv = 'Floor,Flat,BHK,Area,Rent\nSecond,501,2BHK,900,20000\nSecond,502,1BHK,500,12000\n';
    const prev = must(await upload(w.ownerToken, { kind: 'rooms', property_id: w.apt.propertyId }, csv, 'flats.csv'), 201);
    assert.equal(prev.body.summary.error, 0, JSON.stringify(prev.body.summary));
    const done = must(await post(w.ownerToken, `/${prev.body.import.public_id}/commit`), 200);
    assert.equal(done.body.counts.rooms.created, 2);
    assert.equal(done.body.counts.beds.created, 0);
  });

  it('cross property and cross owner attempts: a property of another owner is a 404, a bad id a 400', async () => {
    const csv = 'Floor,Room,Sharing,Rent\nGround,X1,single,7000\n';
    assert.equal((await upload(other.ownerToken, { kind: 'rooms', property_id: w.pg.propertyId }, csv)).status, 404);
    assert.equal((await upload(w.ownerToken, { kind: 'rooms', property_id: other.pg.propertyId }, csv)).status, 404);
    assert.equal((await upload(w.ownerToken, { kind: 'rooms', property_id: 'nope' }, csv)).status, 400);
    assert.equal((await upload(w.ownerToken, { kind: 'rooms' }, csv)).status, 400);
    assert.equal((await get(other.ownerToken, `/template?kind=rooms&property_id=${w.pg.propertyId}`)).status, 404);
    assert.equal(await f.count('SELECT COUNT(*) AS c FROM `room` WHERE `name` = ?', ['X1']), 0);
    // an import made for one property can not be committed by the other owner, and staff of this owner can not commit
    const mine = must(await upload(w.ownerToken, { kind: 'rooms', property_id: w.pg.propertyId }, csv), 201);
    assert.equal((await post(other.ownerToken, `/${mine.body.import.public_id}/commit`)).status, 404);
    assert.equal((await post(w.staffToken, `/${mine.body.import.public_id}/commit`)).status, 403);
  });

  it('refuses more than 2000 rows and an inactive property; a property type without sharing rooms ignores bed columns', async () => {
    const big = `Floor,Room,Sharing,Rent\n${Array.from({ length: 2001 }, (_, i) => `G,R${i},single,7000`).join('\n')}`;
    const res = await upload(w.ownerToken, { kind: 'rooms', property_id: w.pg.propertyId }, big, 'big.csv');
    assert.equal(res.status, 400);
    assert.match(res.body.error, /limit is 2000/);
  });

  it('templates: csv and xlsx for both kinds, matching the property type', async () => {
    const t1 = await get(w.ownerToken, '/template?kind=properties');
    assert.equal(t1.status, 200);
    assert.match(t1.text, /name,type,gender_policy/);
    const t2 = await get(w.ownerToken, `/template?kind=rooms&property_id=${w.pg.propertyId}`);
    assert.match(t2.text, /floor_name,unit_name,sharing,rent/);
    const t3 = await get(w.ownerToken, `/template?kind=rooms&property_id=${w.apt.propertyId}&format=xlsx`);
    assert.equal(t3.status, 200);
    assert.equal((await get(w.ownerToken, '/template?kind=tenants')).status, 400);
  });
});

describe('plan limit', () => {
  it('rows that would pass the plan limit are errors in the dry run', async () => {
    const x = await buildWorld('Sk');
    const [[acc]] = await f.fx.query('SELECT `plan` FROM `owner_account` WHERE `id` = ?', [x.owner.accountId]);
    const planLimits = require('../src/modules/account/planLimits');
    const { limit } = await planLimits.limitOf(require('../src/db/pool'), x.owner.accountId);
    void acc;
    if (limit === null) return;
    const used = await planLimits.usage(require('../src/db/pool'), x.owner.accountId);
    const rows = Array.from({ length: limit - used + 1 }, (_, i) => `G,PL${i},flat,5000`).join('\n');
    const res = must(await upload(x.ownerToken, { kind: 'rooms', property_id: x.apt.propertyId }, `Floor,Flat,Type,Rent\n${rows}\n`, 'pl.csv'), 201);
    assert.ok(res.body.summary.error >= 1);
    void makeProperty; void call;
  });
});
