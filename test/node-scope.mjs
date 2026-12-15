// Exercise the actual picker and the same predicate used by the callback route.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const outfile = path.resolve('.tmpbuild/node-scope.mjs');
await build({
  entryPoints: ['src/services/nodePool.ts'], bundle: true, platform: 'node', format: 'esm', outfile,
  plugins: [{ name: 'fixture', setup(b) {
    b.onLoad({ filter: /db[\\/]nodes\.ts$/ }, () => ({
      contents: 'export async function listActiveNodes(env) { return env.nodes; }',
    }));
  } }],
});
const { pickNode, NodeCapability, nodeAllowsUser } = await import(pathToFileURL(outfile));
const node = { id: 1, type: 'slave', capabilities: 'GA==', weight: 100, settings: { allowed_users: [7] } };
const other = { ...node, id: 2, weight: 1, settings: { allowed_users: ['8'] } };
const env = { nodes: [node, other] };
for (const flag of [NodeCapability.RemoteDownload, NodeCapability.Transcode]) {
  assert.equal(await pickNode(env, flag, 8), other);
  assert.equal(await pickNode(env, flag, 7), node);
  assert.equal(await pickNode(env, flag, 9), null);
  assert.equal(await pickNode({ nodes: [{ ...other, capabilities: 'Ag==' }] }, flag, 8), null);
}
for (const allowed_users of [null, undefined, [], '7', [true], [['*']], [{}], [0]]) {
  assert.equal(nodeAllowsUser({ ...node, settings: { allowed_users } }, 1), false);
}
assert.equal(nodeAllowsUser({ ...node, settings: { allowed_users: ['*'] } }, 8), true);
const legacy = { ...node, capabilities: '{"allowed_users":[9]}', settings: null };
assert.equal(nodeAllowsUser(legacy, 9), true);
assert.equal(nodeAllowsUser({ ...legacy, settings: { allowed_users: [] } }, 9), false);
console.log('Node dispatch and callback scopes passed');
