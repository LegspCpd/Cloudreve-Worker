// 把 sharePurchase.ts 的 SQL 常量单独打成一个 ESM，供 PGlite 契约测试直接跑。
// 涉及钱的 SQL 不该只靠类型检查，这里让真 Postgres 内核执行一遍。
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'node_modules', '.cache', 'sharepurchase');
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [path.join(ROOT, 'src/db/sharePurchase.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: path.join(outDir, 'sharePurchase.mjs'),
  logLevel: 'silent',
});
