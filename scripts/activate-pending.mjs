/**
 * 待命补丁激活器。
 *
 * patches-optional/ 不参与构建（fetch-frontend.mjs 只 walk frontend-patches/）。
 * 里面 pending-upstream/ 放的是照上游 open PR 合成的成品文件 —— 上游合并后，
 * 用这个脚本把对应文件拷进 frontend-patches/，然后走正常发版流程即可。
 *
 * 用法：
 *   node scripts/activate-pending.mjs --list
 *   node scripts/activate-pending.mjs pr349-wopi-newtab
 *   node scripts/activate-pending.mjs pr344-obs-callback pr340-oidc-nonce
 *   node scripts/activate-pending.mjs --check          # 校验目标文件是否还是副本原样（没被本地改过）
 *
 * 脚本只做拷贝 + 打印下一步，不自动提交、不自动发版。拷贝后包名（补丁指纹）
 * 会变，必须推分支 → CI 出三个新包 → 本地换 frontend/ → 重建 EO 产物 → 合 main。
 */
import { cpSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PENDING = path.join(ROOT, 'patches-optional', 'pending-upstream', 'frontend');
const TARGET = path.join(ROOT, 'frontend-patches');

/** 每个 PR 的成品文件 → 在 frontend-patches 里的落点 */
const FILES = {
  'pr349-wopi-newtab': {
    from: 'viewer.ts',
    to: 'src/redux/thunks/viewer.ts',
    label: 'WOPI「新窗口打开」绕过 iframe 外壳（前端 PR #349 / 上游 issue #3609）',
  },
  'pr345-flat-tree-more': {
    from: 'TreeFiles.tsx',
    to: 'src/component/FileManager/TreeView/TreeFiles.tsx',
    label: '扁平树不显示「显示更多」按钮（前端 PR #345 / 上游 issue #3503）',
  },
  'pr344-obs-callback': {
    files: [
      { from: 'api.ts', to: 'src/api/api.ts' },
      { from: 'uploader-api-index.ts', to: 'src/component/Uploader/core/api/index.ts' },
      { from: 'obs.ts', to: 'src/component/Uploader/core/uploader/obs.ts' },
    ],
    label: 'OBS 分片上传完成后回调 /callback/obs/...（前端 PR #344）',
  },
  'pr340-oidc-nonce': {
    files: [
      { from: 'user.ts', to: 'src/api/user.ts' },
      { from: 'Authorize.tsx', to: 'src/component/Pages/Login/Authorize.tsx' },
      { from: 'SignIn.tsx', to: 'src/component/Pages/Login/Signin/SignIn.tsx' },
    ],
    label: 'OAuth consent 的 nonce 透传（前端 PR #340）',
  },
  'pr346-i18n-typo': {
    dir: 'public/locales',
    label: '12 种语言 dashboard.json 的输入提示拼写修正（前端 PR #346）',
  },
};

const entries = (key) => {
  const meta = FILES[key];
  if (!meta) return [];
  if (meta.dir) {
    const out = [];
    const base = path.join(PENDING, key, meta.dir);
    const walk = (d) => {
      for (const n of readdirSync(d)) {
        const p = path.join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else out.push({ from: path.relative(path.join(PENDING, key), p), to: path.join(meta.dir, path.relative(base, p)) });
      }
    };
    walk(base);
    return out;
  }
  return meta.files ?? [{ from: meta.from, to: meta.to }];
};

const args = process.argv.slice(2);
if (args.includes('--list') || args.length === 0) {
  console.log('待命的前端 PR（上游尚未合并，文件已备好）：\n');
  for (const [key, meta] of Object.entries(FILES)) {
    console.log(`  ${key.padEnd(24)} ${meta.label}`);
    console.log(`    落点: ${entries(key).map((e) => e.to).join(', ')}`);
  }
  console.log('\n用法: node scripts/activate-pending.mjs <key> [key...]');
  process.exit(0);
}

if (args.includes('--check')) {
  let bad = 0;
  for (const key of Object.keys(FILES)) {
    for (const e of entries(key)) {
      const src = path.join(PENDING, key, e.from);
      const dst = path.join(TARGET, e.to);
      const same = existsSync(dst) && readFileSync(src, 'utf8') === readFileSync(dst, 'utf8');
      if (same) {
        console.log(`  已激活 ${key}: ${e.to}`);
      } else {
        bad += 1;
        console.log(`  待命   ${key}: ${e.to}`);
      }
    }
  }
  console.log(`\n${bad} 个文件仍在待命（没进 frontend-patches/），符合预期。`);
  process.exit(0);
}

const keys = args.filter((a) => !a.startsWith('-'));
for (const key of keys) {
  if (!FILES[key]) {
    console.error(`未知 PR: ${key}（用 --list 看清单）`);
    process.exit(1);
  }
}
for (const key of keys) {
  for (const e of entries(key)) {
    const src = path.join(PENDING, key, e.from);
    const dst = path.join(TARGET, e.to);
    if (!existsSync(src)) {
      console.error(`缺待命文件: ${src}`);
      process.exit(1);
    }
    cpSync(src, dst);
    console.log(`  激活 ${key}: ${e.to}`);
  }
}
console.log(`
已拷进 frontend-patches/。下一步（一步都不能少）：

  1. node scripts/fetch-frontend.mjs --asset-name   # 看新包名（补丁指纹已变）
  2. git checkout -b feat/activate-<pr>
  3. git add frontend-patches/ && git commit
  4. git push → 等 Build Frontend 出三个新包
  5. mv frontend /tmp/fe-old && FRONTEND_VARIANT=cloudflare node scripts/fetch-frontend.mjs
     （本机裸 fetch 不走代理，包要 curl 走代理下载后解到 frontend/，见 .workbuddy/memory）
  6. FRONTEND_VARIANT=cloudflare node scripts/build-edgeone.mjs
     && node scripts/build-edgeone.mjs --check
  7. 提交 EO 产物 → 合 main → 推送 → 等 CI 绿
`);
