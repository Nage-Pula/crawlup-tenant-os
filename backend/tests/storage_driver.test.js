'use strict';

// One conformance suite, run against the local disk driver and against the S3 driver (on a fake client, no network).
// Whatever one driver promises, the other must promise too, because callers cannot tell them apart.

require('./helpers/env');
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { makeLocalDriver } = require('../src/storage/localDriver');
const { makeS3Driver } = require('../src/storage/s3Driver');

// A tiny in memory S3: records every command, keeps objects per bucket and key, answers like S3 does for a missing key.
class FakeCommand { constructor(input) { this.input = input; } }
class PutObjectCommand extends FakeCommand {}
class GetObjectCommand extends FakeCommand {}
class HeadObjectCommand extends FakeCommand {}
class DeleteObjectCommand extends FakeCommand {}

function makeFakeS3() {
  const objects = new Map();
  const calls = [];
  const missing = (name) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: 404 } });
  return {
    objects,
    calls,
    async send(cmd) {
      calls.push(cmd);
      const { Bucket, Key } = cmd.input;
      const id = `${Bucket}/${Key}`;
      if (cmd instanceof PutObjectCommand) {
        objects.set(id, { body: Buffer.from(cmd.input.Body), type: cmd.input.ContentType, sse: cmd.input.ServerSideEncryption });
        return {};
      }
      if (cmd instanceof GetObjectCommand) {
        if (!objects.has(id)) throw missing('NoSuchKey');
        return { Body: Readable.from([objects.get(id).body]) };
      }
      if (cmd instanceof HeadObjectCommand) {
        if (!objects.has(id)) throw missing('NotFound');
        return {};
      }
      if (cmd instanceof DeleteObjectCommand) {
        objects.delete(id);
        return {};
      }
      throw new Error('unexpected command');
    },
  };
}

const commands = { PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand };

async function readAll(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function conformance(name, makeDriver, cleanup = () => {}) {
  describe(`storage driver conformance: ${name}`, () => {
    let driver;
    before(() => { driver = makeDriver(); });
    after(() => cleanup());

    test('put returns a random key of the agreed shape and the bytes come back unchanged', async () => {
      const key = await driver.put(PNG, 'png');
      assert.match(key, /^[0-9a-f]{32}\.png$/);
      const stream = await driver.openReadStream(key);
      assert.ok(stream, 'a stream');
      assert.deepEqual(await readAll(stream), PNG);
    });

    test('two puts of the same bytes get different keys', async () => {
      const a = await driver.put(PNG, 'jpg');
      const b = await driver.put(PNG, 'jpg');
      assert.notEqual(a, b);
      assert.match(a, /\.jpg$/);
    });

    test('exists is true after put and false after delete', async () => {
      const key = await driver.put(PNG, 'webp');
      assert.equal(await driver.exists(key), true);
      await driver.delete(key);
      assert.equal(await driver.exists(key), false);
    });

    test('a missing file gives a null stream, not an error', async () => {
      assert.equal(await driver.openReadStream('0'.repeat(32) + '.png'), null);
      assert.equal(await driver.exists('0'.repeat(32) + '.png'), false);
    });

    test('deleting a file that is already gone is not an error', async () => {
      await driver.delete('1'.repeat(32) + '.png');
      const key = await driver.put(PNG, 'png');
      await driver.delete(key);
      await driver.delete(key);
    });

    test('only jpg, png and webp can be stored', async () => {
      for (const ext of ['gif', 'exe', '', 'PNG', 'png/../x', undefined]) {
        await assert.rejects(() => driver.put(PNG, ext), /invalid file type/, `ext ${String(ext)}`);
      }
    });

    test('keys that are not exactly 32 hex characters plus a type are refused everywhere', async () => {
      const bad = ['../../etc/passwd', 'a.png', '/etc/passwd', `${'a'.repeat(32)}.png/../x.png`, `${'A'.repeat(32)}.png`, `${'a'.repeat(32)}.gif`, '', null, undefined, 42];
      for (const key of bad) {
        await assert.rejects(() => driver.openReadStream(key), /invalid storage key/, `read ${String(key)}`);
        await assert.rejects(() => driver.exists(key), /invalid storage key/, `exists ${String(key)}`);
        await assert.rejects(() => driver.delete(key), /invalid storage key/, `delete ${String(key)}`);
      }
    });
  });
}

// Local driver
const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rentos-storage-test-'));
conformance('local disk', () => makeLocalDriver(path.join(localDir, 'files')), () => fs.rmSync(localDir, { recursive: true, force: true }));

test('local driver: the folder is private (0700) and every file is 0600', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rentos-storage-mode-'));
  try {
    const d = makeLocalDriver(path.join(dir, 'files'));
    const key = await d.put(PNG, 'png');
    assert.equal(fs.statSync(path.join(dir, 'files')).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(dir, 'files', key)).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// S3 driver on the fake client
let fake;
conformance('s3 (fake client)', () => {
  fake = makeFakeS3();
  return makeS3Driver({ client: fake, bucket: 'rentos-test-screenshots', prefix: 'pay/', commands });
});

describe('s3 driver specifics', () => {
  test('every object is private by default: encrypted at rest, real content type, under the prefix, in the configured bucket', async () => {
    const f = makeFakeS3();
    const d = makeS3Driver({ client: f, bucket: 'rentos-test-screenshots', prefix: 'pay/', commands });
    const png = await d.put(PNG, 'png');
    const jpg = await d.put(PNG, 'jpg');
    const webp = await d.put(PNG, 'webp');
    const puts = f.calls.filter((c) => c instanceof PutObjectCommand).map((c) => c.input);
    assert.equal(puts.length, 3);
    for (const input of puts) {
      assert.equal(input.Bucket, 'rentos-test-screenshots');
      assert.match(input.Key, /^pay\/[0-9a-f]{32}\.(png|jpg|webp)$/);
      assert.equal(input.ServerSideEncryption, 'AES256');
      assert.equal(input.ACL, undefined, 'no ACL is ever set');
    }
    assert.deepEqual(puts.map((p) => p.ContentType), ['image/png', 'image/jpeg', 'image/webp']);
    assert.ok(f.objects.has(`rentos-test-screenshots/pay/${png}`));
    assert.ok(f.objects.has(`rentos-test-screenshots/pay/${jpg}`));
    assert.ok(f.objects.has(`rentos-test-screenshots/pay/${webp}`));
  });

  test('the prefix is never part of the key the app stores', async () => {
    const f = makeFakeS3();
    const d = makeS3Driver({ client: f, bucket: 'b-test', prefix: 'pay/', commands });
    assert.match(await d.put(PNG, 'png'), /^[0-9a-f]{32}\.png$/);
  });

  test('no prefix means the object sits at the top of the bucket', async () => {
    const f = makeFakeS3();
    const d = makeS3Driver({ client: f, bucket: 'b-test', commands });
    const key = await d.put(PNG, 'png');
    assert.ok(f.objects.has(`b-test/${key}`));
  });

  test('a real error (access denied, network) is not hidden as "missing"', async () => {
    const denied = { send: async () => { throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }); } };
    const d = makeS3Driver({ client: denied, bucket: 'b-test', commands });
    const key = '2'.repeat(32) + '.png';
    await assert.rejects(() => d.openReadStream(key), /Access Denied/);
    await assert.rejects(() => d.exists(key), /Access Denied/);
    await assert.rejects(() => d.delete(key), /Access Denied/);
    await assert.rejects(() => d.put(PNG, 'png'), /Access Denied/);
  });

  test('refuses to be built without a bucket or a client', () => {
    assert.throws(() => makeS3Driver({ client: makeFakeS3(), bucket: '', commands }), /S3_BUCKET/);
    assert.throws(() => makeS3Driver({ client: null, bucket: 'b-test', commands }), /client/);
  });

  test('the real SDK commands carry the same inputs (checked without sending anything)', () => {
    const sdk = require('@aws-sdk/client-s3');
    const f = { sent: [], async send(c) { this.sent.push(c); return {}; } };
    const d = makeS3Driver({ client: f, bucket: 'b-test', prefix: 'x/', commands: { PutObjectCommand: sdk.PutObjectCommand, GetObjectCommand: sdk.GetObjectCommand, HeadObjectCommand: sdk.HeadObjectCommand, DeleteObjectCommand: sdk.DeleteObjectCommand } });
    return d.put(PNG, 'png').then(() => {
      assert.ok(f.sent[0] instanceof sdk.PutObjectCommand);
      assert.equal(f.sent[0].input.ServerSideEncryption, 'AES256');
      assert.equal(f.sent[0].input.ContentType, 'image/png');
    });
  });
});

// Which driver the app picks from its settings (child processes, because the settings are read once at start).
describe('driver selection from the environment', () => {
  const { spawnSync } = require('node:child_process');
  const ROOT = path.join(__dirname, '..');
  const emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rentos-select-'));
  const pick = (extra) => {
    const r = spawnSync(process.execPath, ['-e', `
      const s = require(${JSON.stringify(path.join(ROOT, 'src', 'storage'))});
      const out = { configured: s.configured() };
      try { const d = s.getStorage(); out.functions = ['put', 'openReadStream', 'exists', 'delete'].every((f) => typeof d[f] === 'function'); } catch (e) { out.error = e.message; }
      console.log(JSON.stringify(out));
    `], { cwd: emptyCwd, env: { PATH: process.env.PATH, NODE_ENV: 'development', DB_HOST: 'localhost', DB_USER: 'u', DB_NAME: 'n', JWT_SECRET: 'x', ...extra }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };

  test('local is the default', () => {
    assert.deepEqual(pick({ STORAGE_DIR: path.join(emptyCwd, 'f') }), { configured: true, functions: true });
  });

  test('STORAGE_DRIVER=s3 with a bucket and a region builds the S3 driver (no network is touched)', () => {
    assert.deepEqual(pick({ STORAGE_DRIVER: 's3', S3_BUCKET: 'crawlup-staging-screenshots', AWS_REGION: 'ap-south-1', S3_PREFIX: '/pay//' }), { configured: true, functions: true });
  });

  test('s3 without a bucket is "not configured" (uploads answer 503 outside production)', () => {
    assert.equal(pick({ STORAGE_DRIVER: 's3', AWS_REGION: 'ap-south-1' }).configured, false);
    assert.equal(pick({ STORAGE_DRIVER: 's3', S3_BUCKET: 'crawlup-staging-screenshots' }).configured, false);
  });
});
