// Exercise the real storage drivers with offline responses only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { build } from 'esbuild';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const outfile = path.resolve('.tmpbuild/storage-delete.mjs');
await build({
  stdin: { contents: `export * from './src/storage/onedrive';
    export * from './src/storage/s3'; export * from './src/storage/upyun';`, resolveDir: process.cwd() },
  platform: 'node', format: 'esm', bundle: true, packages: 'external', outfile,
  alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' },
});
const { S3CompatibleDriver, OneDriveDriver, UpyunDriver } = await import(pathToFileURL(outfile));
const policy = {
  type: 's3', bucket_name: 'fixture', server: 'https://storage.example.invalid',
  access_key: 'test', secret_key: 'fixture', settings: {},
};

test('S3 signs the checksum of the exact XML payload and preserves key characters', async t => {
  const driver = new S3CompatibleDriver(policy);
  const send = t.mock.method(globalThis, 'fetch', async () => new Response('<DeleteResult/>'));
  assert.deepEqual(await driver.delete(['文&<件>\r.txt']), []);
  const [, init] = send.mock.calls[0].arguments;
  const headers = new Headers(init.headers);
  assert.equal(headers.get('content-md5'), createHash('md5').update(init.body).digest('base64'));
  assert.match(headers.get('authorization'), /SignedHeaders=[^,]*content-md5/);
  assert.match(init.body, /文&amp;&lt;件&gt;&#(13|xD);\.txt/);
});

test('S3 quiet deletes report individual failures even when HTTP status is 200', async () => {
  const driver = new S3CompatibleDriver(policy);
  driver.signedFetch = async () => new Response(
    '<?xml version="1.0"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
    '<Error><Key>a&amp;b&#xD;文</Key><Code>AccessDenied</Code></Error>' +
    '<Error><Key>&amp;lt;</Key><Code>InternalError</Code></Error></DeleteResult>',
  );
  assert.deepEqual(await driver.delete(['ok', 'a&b\r文', '&lt;']), ['a&b\r文', '&lt;']);
});

test('S3 quiet deletes accept empty 200 and 204 responses but keep ambiguous results', async () => {
  const driver = new S3CompatibleDriver(policy);
  for (const [status, body, failed] of [
    [200, '', []], [200, ' \r\n', []], [204, null, []],
    [202, '', ['a']], [200, '<?xml version="1.0"?>', ['a']], [200, '<html/>', ['a']],
  ]) {
    driver.signedFetch = async () => new Response(body, { status });
    assert.deepEqual(await driver.delete(['a']), failed);
  }
});

test('S3 keeps unconfirmed batches for retry without losing earlier successes', async () => {
  const driver = new S3CompatibleDriver({ ...policy, settings: { s3_delete_batch_size: 2 } });
  for (const body of ['<Error/>', '<DeleteResult><Error>', '<DeleteResult><Error/></DeleteResult>',
    '<DeleteResult><Error><Key>unknown</Key></Error></DeleteResult>']) {
    let count = 0;
    driver.signedFetch = async () => new Response(count++ ? body : '<DeleteResult></DeleteResult>');
    assert.deepEqual(await driver.delete(['one', 'two', 'three']), ['three'], body);
  }
});

test('OneDrive requires a successful result for each requested key, in any order', async () => {
  const drive = new OneDriveDriver({}, { id: 1, type: 'onedrive', settings: {} });
  drive.request = async () => Response.json({ responses: [
    { id: '3', status: 404 }, { id: '0', status: 204 }, { id: '1', status: 503 },
    { id: '7', status: 204 },
  ] });
  assert.deepEqual(await drive.delete(['ok', 'failed', 'missing', 'absent']), ['failed', 'missing']);
  drive.request = async () => Response.json({});
  assert.deepEqual(await drive.delete(['unconfirmed']), ['unconfirmed']);
});

test('Upyun leaves failed requests for retry and treats missing objects as removed', async () => {
  const driver = new UpyunDriver({ ...policy, type: 'upyun' });
  const status = [204, 404, 403, 503];
  driver.fetchUpyun = async () => new Response(null, { status: status.shift() });
  assert.deepEqual(await driver.delete(['ok', 'missing', 'denied', 'offline']), ['denied', 'offline']);
});
