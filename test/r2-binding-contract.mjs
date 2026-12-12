// Deploy must work on accounts with no R2 enabled. A [[r2_buckets]] entry for
// a missing bucket makes wrangler deploy fail with code 10085, so the binding
// is only kept when the bucket actually exists.
import assert from 'node:assert/strict';
import { decideR2Binding, stripR2Binding, addR2Binding } from '../scripts/lib/r2-binding.mjs';

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`  FAIL  ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

console.log('r2 binding decision:');

check('new account, no bucket -> no binding (auto)', () => {
  assert.deepEqual(decideR2Binding({ mode: '', bucketExists: false, createSucceeded: false }), { bind: false });
});

check('new account, bucket created -> bind', () => {
  assert.deepEqual(decideR2Binding({ mode: '', bucketExists: false, createSucceeded: true }), { bind: true });
});

check('existing bucket -> bind', () => {
  assert.deepEqual(decideR2Binding({ mode: '', bucketExists: true, createSucceeded: false }), { bind: true });
});

check('create says already exists (10041) -> bind', () => {
  assert.deepEqual(
    decideR2Binding({ mode: '', bucketExists: false, createSucceeded: false, createOutput: 'error 10041: already exists' }),
    { bind: true },
  );
});

check('R2_BIND=0 -> never bind even if bucket exists', () => {
  assert.deepEqual(decideR2Binding({ mode: '0', bucketExists: true, createSucceeded: false }), { bind: false });
});

check('R2_BIND=1 with no bucket -> explicit error', () => {
  const r = decideR2Binding({ mode: '1', bucketExists: false, createSucceeded: false });
  assert.equal(r.bind, false);
  assert.match(r.error, /R2_BIND=1/);
});

check('strip removes the binding block only', () => {
  const toml = `name = "x"\n\n[[r2_buckets]]\nbinding = "R2"\nbucket_name = "cloudreve-worker"\n\n[[kv_namespaces]]\nbinding = "KV"\n`;
  const out = stripR2Binding(toml);
  assert.ok(!/\[\[r2_buckets\]\]/.test(out));
  assert.ok(/\[\[kv_namespaces\]\]/.test(out));
  assert.ok(/name = "x"/.test(out));
});

check('add appends a binding exactly once', () => {
  const toml = 'name = "x"\n';
  const once = addR2Binding(toml, 'cloudreve-worker');
  assert.ok(/bucket_name = "cloudreve-worker"/.test(once));
  assert.equal(addR2Binding(once, 'cloudreve-worker'), once);
});

console.log(`\n${passed} passed`);
