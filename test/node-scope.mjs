// Exercise the actual picker and the same predicate used by the callback route.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const outfile = path.resolve('.tmpbuild/node-scope.mjs');
await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from './src/services/nodePool';
    export { dispatchArchiveTask } from './src/services/nodeTasks';
  ` }, bundle: true, platform: 'node', format: 'esm', outfile,
  plugins: [{ name: 'fixture', setup(b) {
    b.onResolve({ filter: /^\.\/context$/ }, () => ({ path: './context', external: true }));
    b.onLoad({ filter: /settings[\\/]provider\.ts$/ }, () => ({
      contents: 'export async function loadSettings() { return { siteId: "test", siteUrl: "https://example.invalid" }; }',
    }));
    b.onLoad({ filter: /lib[\\/]nodeRpc\.ts$/ }, () => ({
      contents: `export async function getNodeTask() { throw Error("unexpected poll"); }
        export async function createNodeTask(node, meta, payload) {
          node.task = JSON.parse(payload.state);
          return 42;
        }`,
    }));
    b.onLoad({ filter: /db[\\/]nodes\.ts$/ }, () => ({
      contents: 'export async function listActiveNodes(env) { return env.nodes; }',
    }));
  } }],
});
const { pickNode, NodeCapability, nodeAllowsUser, dispatchArchiveTask } = await import(pathToFileURL(outfile));
const node = { id: 1, type: 'slave', capabilities: 'GA==', weight: 100, settings: { allowed_users: [7] } };
const other = { ...node, id: 2, weight: 1, settings: { allowed_users: ['8'] } };
const env = { nodes: [node, other] };
const direct = { type: 's3', access_key: 'fixture' };
for (const flag of [NodeCapability.RemoteDownload, NodeCapability.Transcode]) {
  assert.equal(await pickNode(env, flag, 8, direct), other);
  assert.equal(await pickNode(env, flag, 7, direct), node);
  assert.equal(await pickNode(env, flag, 9, direct), null);
  assert.equal(await pickNode({ nodes: [{ ...other, capabilities: 'Ag==' }] }, flag, 8, direct), null);
  assert.equal(await pickNode(env, flag, 7, { type: 'local', node_id: 2 }), null);
  assert.equal(await pickNode(env, flag, 8, { type: 'remote', node_id: 2 }), other);
  assert.equal(await pickNode(env, flag, 7, { type: 's3', access_key: null }), null);
  assert.equal(await pickNode(env, flag, 7, { type: 'upyun' }), null);
  const both = { nodes: [node, { ...node, id: 3 }] };
  assert.equal((await pickNode(both, flag, 7, direct, 3, [1, 3]))?.id, 3);
  assert.equal((await pickNode(both, flag, 7, direct, 3, [1]))?.id, 1);
  assert.equal(await pickNode(env, flag, 7, direct, 2, [2]), null);
}
for (const allowed_users of [null, undefined, [], '7', [true], [['*']], [{}], [0]]) {
  assert.equal(nodeAllowsUser({ ...node, settings: { allowed_users } }, 1), false);
}
assert.equal(nodeAllowsUser({ ...node, settings: { allowed_users: ['*'] } }, 8), true);
const legacy = { ...node, capabilities: '{"allowed_users":[9]}', settings: null };
assert.equal(nodeAllowsUser(legacy, 9), true);
assert.equal(nodeAllowsUser({ ...legacy, settings: { allowed_users: [] } }, 9), false);
const { RemoteDownload, Transcode } = NodeCapability;
assert.equal(await pickNode({ nodes: [legacy] }, RemoteDownload, 9, direct), null);
const scoped = { ...legacy, settings: { allowed_users: [9] } };
assert.equal(await pickNode({ nodes: [scoped] }, RemoteDownload, 9, direct), null);
const migrated = { ...scoped, capabilities: 'CA==' };
const upgraded = { nodes: [migrated] };
assert.equal(nodeAllowsUser(migrated, 9), true);
assert.equal(await pickNode(upgraded, RemoteDownload, 9, direct), migrated);
assert.equal(await pickNode(upgraded, RemoteDownload, 7, direct), null);
assert.equal(await pickNode(upgraded, Transcode, 9, direct), null);
assert.equal(await pickNode(upgraded, RemoteDownload, 9, direct, migrated.id, [2]), null);
let minted = 0;
const archiveNode = { ...node, capabilities: 'BA==' };
const archiveEnv = { nodes: [archiveNode] };
const archive = {
  kind: 'extract', taskId: 8, userId: 7, dst: 'cloudreve://my/out/', policy: direct,
  maxExpandedBytes: 60, allowedNodeIds: [2],
  sources: async () => {
    minted++;
    return [{ name: 'test.zip', size: 40, url: 'https://example.invalid/source' }];
  },
};
assert.equal(await dispatchArchiveTask(archiveEnv, archive), null);
assert.equal(minted, 0);
assert.deepEqual(await dispatchArchiveTask(archiveEnv, { ...archive, allowedNodeIds: [1] }),
  { nodeId: 1, nodeTaskId: 42 });
assert.equal(minted, 1);
assert.equal(archiveNode.task.sources[0].name, 'test.zip');
assert.equal(archiveNode.task.max_expanded_bytes, 60);
console.log('Node dispatch and callback scopes passed');
