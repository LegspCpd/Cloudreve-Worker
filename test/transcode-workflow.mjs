import assert from 'node:assert/strict';
import { build } from 'esbuild';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const outfile = path.resolve('.tmpbuild/transcode-workflow.mjs');
await build({
  entryPoints: ['src/services/workflow.ts'], bundle: true, platform: 'node', format: 'esm',
  packages: 'external', alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' }, outfile,
  plugins: [{ name: 'offline', setup(b) {
    b.onLoad({ filter: /services[\\/]download\.ts$/ }, () => ({
      contents: `export const EMPTY_CONTENT_URL = 'empty';
        export class DownloadService {
          async getUrls() { return { urls: [{ url: 'https://example.invalid/video' }] }; }
        }`,
    }));
    b.onLoad({ filter: /services[\\/]nodeTasks\.ts$/ }, () => ({
      contents: `export async function dispatchRemoteDownload() { return { nodeId: 1, nodeTaskId: 3 }; }
        export async function dispatchArchiveTask() { throw Error('unexpected archive'); }
        export async function dispatchTranscode(env, args) { env.sent = args; return { nodeId: 1, nodeTaskId: 2 }; }
        export async function markDispatched(ctx) { if (ctx.fail) throw Error('write failed'); }`,
    }));
  } }],
});
const { WorkflowService } = await import(pathToFileURL(outfile));
const ctx = {
  env: {}, requireUser: () => ({ id: 7 }), preferredPolicy: async () => ({ type: 'onedrive' }),
  requireGroupPermission() {}, groupSettingIdList: () => [1, 3], groupSettingBool: () => true,
  tasks: {
    async create() { ctx.status = 'queued'; return { id: 9 }; },
    async updateStatus(id, status) { ctx.status = status; },
    async byId() { return { id: 9 }; },
  },
};
const service = new WorkflowService(ctx, { async mustResolve(uri) { return { name: uri.name, type: 0 }; } });
const uri = 'cloudreve://my/videos/A%20%23%25.mkv?from=search';
await service.createTranscode({ uri, preset: '480p', nodeId: 3 });
assert.deepEqual(ctx.env.sent.allowedNodeIds, [1, 3]);
assert.equal(ctx.env.sent.preferredNodeId, 3);
assert.equal(ctx.env.sent.userId, 7);
assert.equal(ctx.env.sent.dst, 'cloudreve://my/videos/A%20%23%25_480p.mp4');
await service.createTranscode({ uri: 'cloudreve://my/movie.MP4', preset: 'constructor' });
assert.equal(ctx.env.sent.dst, 'cloudreve://my/movie_720p.mp4');
await assert.rejects(service.createTranscode({ uri: 'cloudreve://my/' + 'x'.repeat(250) + '.mp4' }), /too long/);
ctx.fail = true;
await assert.rejects(service.createTranscode({ uri }), /write failed/);
assert.equal(ctx.status, 'error');
ctx.env.REMOTE_DOWNLOAD_ALLOW_SLAVE_DOMAIN = '1';
globalThis.fetch = async () => { throw Error('unexpected second download'); };
await assert.rejects(service.createRemoteDownload({
  url: 'https://example.invalid/file', dst: 'cloudreve://my/file',
}), /write failed/);
assert.equal(ctx.status, 'error');
console.log('Transcode output paths, presets and failed dispatch recording passed');
