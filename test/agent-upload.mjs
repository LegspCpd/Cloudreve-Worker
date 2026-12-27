// Run the standalone agent against an in-process HTTP origin, bucket and master.
// Only FFmpeg is replaced. Keep Node's real fetch and file streams.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

await fs.mkdir('.tmpbuild', { recursive: true });
const dir = await fs.mkdtemp(path.resolve('.tmpbuild/agent-output-'));
const root = path.join(dir, 'data');
const source = await fs.readFile('agent/cloudreve-node-agent.mjs', 'utf8');
const fixture = source.slice(0, source.indexOf('async function handle(req, res)'))
  .replace('await runFfmpeg([', 'await fakeEncoder([');
await fs.writeFile(path.join(dir, 'agent.mjs'), fixture + `
async function fakeEncoder(args) {
  await fsp.copyFile(args[args.indexOf('-i') + 1], args.at(-1));
  if (globalThis.failEncoder) throw Error('encoder failed');
}
export { runTranscodeTask, runCreateArchiveTask, runExtractArchiveTask, tasks };
`);
process.argv.push('--root', root, '--secret', 'fixture', '--enable-transcode', '--allow-private-fetch');
const { runTranscodeTask, runCreateArchiveTask, runExtractArchiveTask, tasks } =
  await import(pathToFileURL(path.join(dir, 'agent.mjs')));
const calls = [];
let mode = 's3';
let zip;
const server = http.createServer(async (req, res) => {
  const buffers = [];
  for await (const b of req) buffers.push(b);
  const data = Buffer.concat(buffers).toString();
  calls.push({ url: req.url, headers: req.headers, method: req.method, data, bytes: Buffer.concat(buffers) });
  if (req.url === '/source') return res.end('abcdefg');
  if (req.url === '/archive') return res.end(zip);
  if (req.url.endsWith('/prepare')) {
    const drive = mode === 'onedrive';
    const size = JSON.parse(data).upload_request.props.size;
    const chunk = size > 7 ? 64 : 3;
    return res.end(JSON.stringify({ code: 0, data: {
      ChunkSize: chunk, CallbackSecret: 'secret',
      Props: {
        UploadSessionID: 'sid', SavePath: 'disk/file', Driver: drive ? 'onedrive' : 's3',
        UploadUrls: drive ? [base + '/drive'] : Array.from({ length: Math.ceil(size / chunk) }, (_, i) => base + '/part/' + (i + 1)),
        CompleteURL: drive ? undefined : base + '/merge',
      },
    } }));
  }
  if (req.url.startsWith('/part/')) {
    res.setHeader('ETag', '"tag' + req.url.at(-1) + '&<x>"');
    return res.end();
  }
  if (req.url === '/merge') {
    if (mode === 'bad-merge') return res.end('<Error><Code>InvalidPart</Code></Error>');
    if (mode === 'nested-result') return res.end('<Error><Detail><CompleteMultipartUploadResult/></Detail></Error>');
    if (mode === 'truncated') return res.end('<CompleteMultipartUploadResult><Bucket>test</Bucket>');
    if (mode === 'namespaced') return res.end('  <?xml version="1.0"?>\n<s:CompleteMultipartUploadResult xmlns:s="urn:s3"><s:Key>file</s:Key></s:CompleteMultipartUploadResult>');
    return res.end('<CompleteMultipartUploadResult/>');
  }
  if (req.url === '/drive') res.statusCode = req.headers['content-range'] === 'bytes 6-6/7' ? 201 : 202;
  res.end(JSON.stringify({ code: mode === 'bad-callback' && req.url.includes('/callback/') ? 40001 : 0 }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
const run = () => runTranscodeTask({ src_url: base + '/source', master_site_url: base, user_id: 2, node_id: 1, dst: 'cloudreve://my/out.mp4' }, 1);
try {
  for (mode of ['s3', 'onedrive', 'bad-merge', 'nested-result', 'truncated', 'namespaced', 'bad-callback', 'encoder-error']) {
    calls.length = 0;
    globalThis.failEncoder = mode === 'encoder-error';
    if (mode === 's3' || mode === 'onedrive' || mode === 'namespaced') {
      await run();
      const parts = calls.filter(c => c.url.startsWith('/part/') || c.url === '/drive');
      assert.deepEqual(parts.map(c => c.data), ['abc', 'def', 'g']);
      assert.equal(calls.at(-1).url, '/api/v4/callback/' + (mode === 'onedrive' ? mode : 's3') + '/sid/secret');
      if (mode !== 'onedrive') {
        assert.equal(calls.at(-1).method, 'GET');
        const merge = calls.at(-2);
        assert.equal(merge.url, '/merge');
        assert.equal(merge.method, 'POST');
        assert.match(merge.data, /<PartNumber>1<\/PartNumber>.*tag1.*tag2.*tag3/);
        assert.ok(merge.data.includes('<ETag>"tag1&amp;&lt;x&gt;"</ETag>'));
        for (const c of [...parts, merge]) assert.equal(c.headers['content-type'], 'application/octet-stream');
      } else {
        assert.equal(calls.at(-1).method, 'POST');
        assert.deepEqual(parts.map(c => c.headers['content-range']), ['bytes 0-2/7', 'bytes 3-5/7', 'bytes 6-6/7']);
      }
    } else {
      await assert.rejects(run(), /merge|callback|encoder failed/i);
      if (mode !== 'encoder-error') assert.ok(calls.at(-1).url.endsWith('/failed'));
      if (['bad-merge', 'nested-result', 'truncated'].includes(mode)) assert.ok(!calls.some(c => c.url.includes('/callback/')));
    }
    assert.deepEqual(await fs.readdir(root), [], mode + ' leaked temporary files');
  }

  mode = 's3';
  calls.length = 0;
  tasks.set(2, {});
  const state = { master_site_url: base, user_id: 2, node_id: 1, dst: 'cloudreve://my/test.zip',
    sources: [{ url: base + '/source', name: 'sub/a#%20.txt', size: 7 }] };
  const uploaded = () => Buffer.concat(calls.filter(c => c.url.startsWith('/part/')).map(c => c.bytes));
  await runCreateArchiveTask(state, 2);
  assert.equal(calls.at(-1).url, '/api/v4/callback/s3/sid/secret');
  zip = uploaded();
  assert.equal(zip.subarray(0, 2).toString(), 'PK');
  assert.equal(zip.length, JSON.parse(calls.find(c => c.url.endsWith('/prepare')).data).upload_request.props.size);
  assert.deepEqual(await fs.readdir(root), []);

  const extract = { ...state, dst: 'cloudreve://my/result/',
    sources: [{ url: base + '/archive', name: 'test.zip', size: zip.length }] };
  calls.length = 0;
  await runExtractArchiveTask(extract, 2);
  assert.equal(calls.at(-1).url, '/api/v4/callback/s3/sid/secret');
  assert.equal(uploaded().toString(), 'abcdefg');
  assert.equal(JSON.parse(calls.find(c => c.url.endsWith('/prepare')).data).upload_request.props.uri,
    'cloudreve://my/result/sub/a%23%2520.txt');
  assert.deepEqual(await fs.readdir(root), []);

  calls.length = 0;
  mode = 'bad-merge';
  await assert.rejects(runCreateArchiveTask(state, 2), /merge/i);
  assert.ok(calls.at(-1).url.endsWith('/failed'));
  assert.ok(!calls.some(c => c.url.includes('/callback/')));
  assert.deepEqual(await fs.readdir(root), []);
  calls.length = 0;
  await assert.rejects(runCreateArchiveTask({ ...state, sources: [{ ...state.sources[0], size: 6 }] }, 2), /size|exceed/i);
  assert.ok(!calls.some(c => c.url.endsWith('/prepare')));
  assert.deepEqual(await fs.readdir(root), []);
  mode = 's3';
  calls.length = 0;
  await assert.rejects(runExtractArchiveTask({ ...extract, max_expanded_bytes: 6 }, 2), /limit/i);
  assert.ok(!calls.some(c => c.url.endsWith('/prepare')));
  assert.deepEqual(await fs.readdir(root), []);
  const dataOffset = zip.indexOf('abcdefg');
  assert.ok(dataOffset > 0);
  zip[dataOffset] ^= 1;
  await assert.rejects(runExtractArchiveTask(extract, 2), /checksum/i);
  assert.ok(!calls.some(c => c.url.endsWith('/prepare')));
  assert.deepEqual(await fs.readdir(root), []);

  calls.length = 0;
  await runCreateArchiveTask({ ...state, sources: [
    { name: 'empty/', size: 0, url: '' },
    { name: 'nest/file #.txt', size: 0, url: '' },
  ] }, 2);
  zip = uploaded();
  calls.length = 0;
  await runExtractArchiveTask({ ...extract, sources: [{ ...extract.sources[0], size: zip.length }] }, 2);
  const creations = calls.filter(c => c.url.endsWith('/create')).map(c => JSON.parse(c.data));
  assert.deepEqual(creations.map(c => [c.path, c.type, c.user_id]), [
    ['cloudreve://my/result/empty', 1, 2],
    ['cloudreve://my/result/nest', 1, 2],
    ['cloudreve://my/result/nest/file%20%23.txt', 0, 2],
  ]);
  assert.deepEqual(await fs.readdir(root), []);
} finally {
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
}
console.log('Agent multipart, OneDrive, callback errors and temporary file cleanup passed');
