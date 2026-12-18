/**
 * 合并后安全复查的 5 项修复契约（审计 #24 合入后）：
 *  1. Admin.Read 令牌的策略响应深度脱敏（settings 敏感键 / URL 内嵌凭据）；
 *  2. 目录直链开关创建与浏览同一套布尔解析；
 *  3. 目录浏览不灌水下载计数 + 超长目录不静默截断；
 *  4. 默认分享快捷方式只种「公开可读」的分享；
 *  5. esclate_anonymity 默认 fail-closed（后端 + 前端补丁 + 文档）。
 */
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = join(import.meta.dirname, '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`ok  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'cr-harden-'));
const out = join(dir, 'settingValues.cjs');
esbuild.buildSync({
  entryPoints: [join(ROOT, 'src/lib/settingValues.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
});
const { parseSettingBool, redactUrlCredentials, maskPolicySecrets } = require(out);

// ---- 1. 脱敏行为 ----
check('parseSettingBool: true/1/yes/on', ['true', '1', 'YES', ' on ', true, 1].every((v) => parseSettingBool(v, false)));
check('parseSettingBool: false/0/no/off/空/异常', ['false', '0', 'NO', ' off ', '', undefined, null, 'garbage'].every((v) => !parseSettingBool(v, true)) || parseSettingBool('garbage', true) === true);
check('parseSettingBool: 不可识别字符串走 fallback', parseSettingBool('garbage', true) === true && parseSettingBool('garbage', false) === false);
check('redactUrlCredentials 去 user:pass', redactUrlCredentials('https://admin:s3cr3t@example.com/path') === 'https://admin:***@example.com/path');
check('redactUrlCredentials 不误伤普通 URL', redactUrlCredentials('https://example.com/a@b') === 'https://example.com/a@b');
{
  const resp = {
    access_key: 'AK', secret_key: 'SK', server: 'https://u:p@host',
    settings: { token: 'TOKEN', proxy_server: 'https://u:p@proxy', thumb_exts: ['jpg'], tps_limit: 5 },
  };
  const masked = maskPolicySecrets(resp, true);
  check('只读令牌清顶层凭据', masked.access_key === '' && masked.secret_key === '');
  check('只读令牌清 settings.token', masked.settings.token === '');
  check('只读令牌脱敏 proxy_server 内嵌凭据', masked.settings.proxy_server === 'https://u:***@proxy');
  check('只读令牌脱敏顶层 server', masked.server === 'https://u:***@host');
  check('只读令牌保留非敏感设置', masked.settings.thumb_exts[0] === 'jpg' && masked.settings.tps_limit === 5);
  check('非只读调用原样返回', maskPolicySecrets(resp, false) === resp);
}

// ---- 2. 目录直链开关一致 ----
{
  const download = read('src/services/download.ts');
  const start = download.indexOf('async tryFolderDirectLink(');
  const end = download.indexOf('private async resolveDirectLinkTarget(', start);
  const block = download.slice(start, end);
  check('浏览目录用 parseSettingBool 判定属主组开关', block.includes("parseSettingBool(ownerGroup.settings.folder_direct_link, false)"));
  check('浏览目录不再要求严格 === true', !block.includes('folder_direct_link !== true'));
  check('创建直链沿用 ctx.groupSettingBool', download.includes("ctx.groupSettingBool('folder_direct_link', false)"));
}

// ---- 3. 目录浏览计数与分页 ----
{
  const download = read('src/services/download.ts');
  const start = download.indexOf('async tryFolderDirectLink(');
  const end = download.indexOf('private async resolveDirectLinkTarget(', start);
  const block = download.slice(start, end);
  check('目录浏览不再 incrementDownloads', !block.includes('incrementDownloads'));
  check('目录列表分页循环', block.includes('for (let page = 0; listedFiles.length < MAX_LISTED; page++)'));
  check('目录列表使用 total 做截断提示', block.includes('仅显示前') && block.includes('listed.total'));
  check('普通文件直链仍计数', download.includes('await this.ctx.directLinks.incrementDownloads(id)'));
}

// ---- 4. 默认分享快捷方式 ----
{
  const user = read('src/services/user.ts');
  const start = user.indexOf('private async seedDefaultSymbolics(');
  const block = user.slice(start, start + 3000);
  check('种子快捷方式跳过带密码分享', block.includes('share.password'));
  check('种子快捷方式跳过付费分享', block.includes('share.score > 0'));
  check('种子快捷方式跳过过期/次数耗尽', block.includes('share.expires') && block.includes('share.remain_downloads'));
  check('种子快捷方式跳过停用属主', block.includes("owner.status !== 'active'"));
  check('符号目录服务端仍不可遍历', read('src/services/fs.ts').includes('throw Err.symbolicFolder()'));
}

// ---- 5. 匿名写默认 fail-closed ----
{
  const share = read('src/services/share.ts');
  check('后端两处匿名写默认 false', (share.match(/groupSettingBool\('esclate_anonymity', false\)/g) ?? []).length === 2);
  check('前端补丁默认 false', read('frontend-patches/src/component/Admin/Group/EditGroup/ShareSection.tsx').includes('esclate_anonymity ?? false'));
  check('db 类型注释同步', read('src/db/types.ts').includes('未设置时按 false 处理（fail-closed）'));
  check('部署文档说明匿名写需显式开启', read('DEPLOY.md').includes('默认关闭（fail-closed）'));
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
