// Pro 功能对齐契约（2026-12-18）。
//
// 对齐官方 Cloudreve Pro 组级/站点级设置与前端入口：
//   - 组设置：share_free / esclate_anonymity / folder_direct_link /
//             migrate_policy / allowed_nodes / allow_select_node / default_pinned
//   - 站点设置：default_symbolics / app_feedback / app_forum
//   - 目录直链、存储策略转移开关、任务节点过滤与自选、压缩/解压大小上限
//   - 前端 Pro 占位组件（ShareSection / UploadDownloadSection / FileManagementSection /
//     DefaultPinnedSection / SiteInformation / CustomProps / SharesInput / MultipleNodeSelectionInput）
//
// 跑法：node test/pro-parity-contract.mjs
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
let passed = 0; let failed = 0;
const check = (label, ok, detail = '') => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// 1) 类型与上下文助手
const types = read('src/db/types.ts');
for (const field of ['share_free', 'esclate_anonymity', 'folder_direct_link', 'migrate_policy', 'allowed_nodes', 'allow_select_node', 'default_pinned']) {
  check(`GroupSetting 声明 ${field}`, new RegExp(`\\b${field}\\?:`).test(types));
}
const ctx = read('src/services/context.ts');
check('AppContext 提供 groupSettingBool', /groupSettingBool\(/ .test(ctx));
check('AppContext 提供 groupSettingIdList', /groupSettingIdList\(/ .test(ctx));

// 2) 后端消费点
const fsSrc = read('src/services/fs.ts');
check('付费分享闸门支持 share_free 组设置', /share_free[\s\S]{0,80}groupSettingBool|groupSettingBool\('share_free'/.test(fsSrc));
check('transferPolicy 受 migrate_policy 组设置约束', /groupSettingBool\('migrate_policy'/.test(fsSrc));
check('create() 允许 sys:shared_owner 与 sys:shared_redirect 成对出现', /MetadataSharedOwner/.test(fsSrc) && /hasRedirect/.test(fsSrc));

const shareSrc = read('src/services/share.ts');
check('share.create 受 esclate_anonymity 约束', /groupSettingBool\('esclate_anonymity'/.test(shareSrc));
check('share.info 支持 share_free 组设置', /groupSettingBool\('share_free'/.test(shareSrc));
check('share.purchase / save 支持 share_free 组设置', (shareSrc.match(/groupSettingBool\('share_free'/g) || []).length >= 3);

const wf = read('src/services/workflow.ts');
check('打包受 compress_size 组设置约束', /compress_size/.test(wf) && /workflowByteLimitFor/.test(wf));
check('解压受 decompress_size 组设置约束', /decompress_size/.test(wf) && /workflowByteLimitFor/.test(wf));
check('远程下载读取 allowed_nodes / allow_select_node', /groupSettingIdList\('allowed_nodes'\)/.test(wf) && /groupSettingBool\('allow_select_node'/.test(wf));
check('转码读取 allowed_nodes / allow_select_node', /allowedNodeIds: this\.ctx\.groupSettingIdList\('allowed_nodes'\)/.test(wf));

const pool = read('src/services/nodePool.ts');
check('pickNode 支持 allowedNodeIds 过滤', /allowedNodeIds/.test(pool) && /allowed\.has\(n\.id\)/.test(pool));

const userSrc = read('src/services/user.ts');
check('user 响应合并 default_pinned', /default_pinned/.test(userSrc) && /@share/.test(userSrc));
check('注册时按 default_symbolics 创建快捷方式', /seedDefaultSymbolics/.test(userSrc) && /default_symbolics/.test(userSrc));

const dl = read('src/services/download.ts');
check('createDirectLink 支持 folder_direct_link', /folder_direct_link/.test(dl));
check('DownloadService 提供 tryFolderDirectLink', /tryFolderDirectLink\(/.test(dl));
check('index.ts 目录直链走 tryFolderDirectLink', /tryFolderDirectLink/.test(read('src/index.ts')));

const defaults = read('src/settings/defaults.ts');
for (const k of ['default_symbolics', 'app_feedback', 'app_forum']) {
  check(`默认设置包含 ${k}`, new RegExp(`\\b${k}:`).test(defaults));
}
const siteSrc = read('src/routes/site.ts');
check('site config/app 暴露 app_feedback / app_forum', /app_feedback/.test(siteSrc) && /app_forum/.test(siteSrc));
const adminSrc = read('src/routes/admin.ts');
check('admin summary version.pro 为 false（前端不再显示 Pro 标签）', /pro:\s*false/.test(adminSrc));

// 3) 前端补丁
const fe = (p) => existsSync(path.join(ROOT, 'frontend-patches', p)) && read(path.join('frontend-patches', p));
check('ShareSection 恢复 shareFree / esclateAnonymity 开关', /share_free/.test(fe('src/component/Admin/Group/EditGroup/ShareSection.tsx') || '') && /esclate_anonymity/.test(fe('src/component/Admin/Group/EditGroup/ShareSection.tsx') || ''));
check('UploadDownloadSection 恢复 folderDirectLink 开关', /folder_direct_link/.test(fe('src/component/Admin/Group/EditGroup/UploadDownloadSection.tsx') || ''));
check('FileManagementSection 恢复 migratePolicy / allowSelectNode', /migrate_policy/.test(fe('src/component/Admin/Group/EditGroup/FileManagementSection.tsx') || '') && /allow_select_node/.test(fe('src/component/Admin/Group/EditGroup/FileManagementSection.tsx') || ''));
check('DefaultPinnedSection 补丁存在且不受 ProChip 拦截', !!fe('src/component/Admin/Group/EditGroup/DefaultPinnedSection.tsx') && !/ProChip/.test(fe('src/component/Admin/Group/EditGroup/DefaultPinnedSection.tsx') || ''));
check('SharesInput 补丁受控且可编辑', !!fe('src/component/Admin/Common/SharesInput.tsx') && /onChange/.test(fe('src/component/Admin/Common/SharesInput.tsx') || ''));
check('MultipleNodeSelectionInput 补丁读取节点并写回 allowed_nodes', !!fe('src/component/Admin/Group/EditGroup/MultipleNodeSelectionInput.tsx') && /allowed_nodes/.test(fe('src/component/Admin/Group/EditGroup/MultipleNodeSelectionInput.tsx') || ''));
check('SiteInformation 开放公告与 app_feedback / app_forum 编辑', /app_feedback/.test(fe('src/component/Admin/Settings/SiteInformation/SiteInformation.tsx') || '') && /announcement/.test(fe('src/component/Admin/Settings/SiteInformation/SiteInformation.tsx') || ''));
check('CustomProps 解除 user 类型 Pro 门槛', !/ProDialog/.test(fe('src/component/Admin/FileSystem/CustomProps/CustomPropsSetting.tsx') || '') && !/pro:\s*true/.test(fe('src/component/Admin/FileSystem/CustomProps/DraggableCustomPropsRow.tsx') || ''));
check('UserSession 的 default_symbolics 绑定 SharesInput', /default_symbolics/.test(fe('src/component/Admin/Settings/UserSession/UserSession.tsx') || '') && /onChange/.test(fe('src/component/Admin/Settings/UserSession/UserSession.tsx') || ''));
check('前端 GroupSetting 类型声明新增 Pro 字段', /share_free\?:/.test(fe('src/api/dashboard.ts') || ''));

// 4) Pro 标签/弹窗壳移除
const allFrontend = (() => {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, name.name);
      if (name.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name.name)) out.push(readFileSync(full, 'utf8'));
    }
  };
  walk(path.join(ROOT, 'frontend-patches', 'src'));
  return out.join('\n');
})();
check('前端补丁不再出现 label="Pro" / ProChip 渲染', !/label="Pro"/.test(allFrontend));
check('管理导航不再按 pro 过滤', !/filter\(\(item\) => !item\.pro\)/.test(allFrontend));
check('Home 不再显示 Pro 徽章', !/summary\.version\.pro/.test(fe('src/component/Admin/Home/Home.tsx') || ''));

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
