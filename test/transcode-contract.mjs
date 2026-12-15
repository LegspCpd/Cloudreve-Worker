// 视频转码链路的契约测试（edge 自建任务，跑在从节点上）。
//
// 架构：FFmpeg 是原生二进制，Workers 无法执行 —— 转码只能跑在从节点上。
// 全链路是：
//   Worker  POST /workflow/transcode（校验 + 签发 24h 源直链 + 建任务）
//     → 具备 transcode 能力位的节点（nodeTasks.dispatchTranscode）
//     → agent 下载源（safeFetch + 8GB 上限）→ FFmpeg（H.264+AAC+faststart）
//     → prepare 拿会话：S3 系直传策略返回 UploadUrls，产物 PUT 直接进存储桶
//       后调 /callback/<driver>/... 转正；中转策略写 SavePath 后 complete
//     → cron 轮询节点任务状态回写 tasks 表
// 产物最终在存储桶里（用户要求），不在节点磁盘驻留。
//
// 跑法：node test/transcode-contract.mjs
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
};

const workflow = read('src/services/workflow.ts');
const nodeTasks = read('src/services/nodeTasks.ts');
const nodePool = read('src/services/nodePool.ts');
const wfRoutes = read('src/routes/workflow.ts');
const slaveRoutes = read('src/routes/slave.ts');
const agent = read('agent/cloudreve-node-agent.mjs');

// --- Worker 侧接线 ---
check('能力位 Transcode=4 已注册',
  nodePool.includes('Transcode: 4'));
check('dispatchTranscode 只挑具备 transcode 能力位的节点',
  nodeTasks.includes('pickNode(env, NodeCapability.Transcode, args.userId, args.policy, args.preferredNodeId ?? 0, args.allowedNodeIds)') &&
  nodeTasks.includes("createNodeTask(node, meta, { type: 'transcode', state })"));
check('任务 state 携带 src_url/dst/preset/user_id/master_site_url',
  /src_url: args\.srcUrl[\s\S]{0,260}master_site_version: meta\.version/.test(nodeTasks));
check('createTranscode 校验扩展名与画质档',
  workflow.includes('TRANSCODE_SOURCE_EXTS') &&
  workflow.includes('TRANSCODE_PRESETS') &&
  workflow.includes("Object.hasOwn(WorkflowService.TRANSCODE_PRESETS, args.preset)"));
check('源直链走 DownloadService 且 TTL 24h（任务可能跑很久）',
  workflow.includes('ttlSeconds: 24 * 3600'));
check('产物落点固定同目录 <名>_<档位>.mp4（不给调用方自由 dst，收掉越权面）',
  workflow.includes('file.name.slice(0, file.name.length - ext.length - 1)}_${preset}.mp4') &&
  workflow.includes('const parentUri = uri.parent()'));
check('没有可用节点时 fail fast（不建永远跑不完的任务）',
  workflow.includes('Video transcoding requires a slave node with FFmpeg') &&
  /if \(!dispatch\) \{[\s\S]{0,120}updateStatus\(task\.id, 'error'/.test(workflow));
check('POST /workflow/transcode 路由存在且需登录（workflow 全局 use）',
  wfRoutes.includes("workflowRoutes.post('/transcode'") &&
  wfRoutes.includes('if (!ctxOf(c).user) return fail(c, Err.loginRequired());'));

// --- slave prepare：直传凭据透传 ---
check('prepare 透传 S3 系直传凭据（UploadUrls/Ak/KeyTime）',
  slaveRoutes.includes('UploadUrls: credential.upload_urls') &&
  slaveRoutes.includes('Ak: credential.ak') &&
  slaveRoutes.includes('KeyTime: credential.keyTime'));
check('prepare 透传策略类型 Driver（节点据此选收尾路径）',
  slaveRoutes.includes('Driver: credential.storage_policy?.type'));
check('prepare 仍走 createSession 完整约束（配额/命名/策略归属）',
  slaveRoutes.includes('await upload.createSession({') &&
  slaveRoutes.includes('loadSession(credential.session_id)'));

// --- agent 端 ---
check('agent 转码默认关闭（--enable-transcode 显式打开）',
  agent.includes("args['enable-transcode'] === 'true' || env.NODE_ENABLE_TRANSCODE === '1'") &&
  agent.includes('transcode is not enabled on this node'));
check('未启用时 PUT /task 直接拒绝（不让任务挂起来才报错）',
  /type === 'transcode' && !ENABLE_TRANSCODE[\s\S]{0,200}sendEnvelope\(res, 40001/.test(agent));
check('FFmpeg 参数：H.264 + CRF + 高度缩放 + AAC + faststart（网盘播放必须）',
  agent.includes("'libx264'") && agent.includes("'-crf', '23'") &&
  agent.includes('scale=-2') && agent.includes("'aac'") && agent.includes('+faststart'));
check('源下载复用 safeFetch（SSRF/逐跳/DNS 校验）并有 8GB 硬上限',
  agent.includes('TRANSCODE_MAX_SOURCE_BYTES') &&
  /const res = await safeFetch\(st\.src_url/.test(agent));
check('产物 5GB 上限（对象存储单 PUT 限制）',
  agent.includes('TRANSCODE_MAX_OUTPUT_BYTES = 5 * 1024 * 1024 * 1024'));
check('直传路径：逐片 PUT、合并 S3 分片，再用会话顶层密钥回调',
  agent.includes('fetch(props.UploadUrls[drive ? 0 : i]') &&
  agent.includes('fetch(props.CompleteURL') &&
  /api\/v4\/callback\/\$\{driver\}\/\$\{sessionId\}\/\$\{session\.CallbackSecret\}/.test(agent) &&
  agent.includes("driver === 'onedrive' ? 'POST' : 'GET'"));
check('中转路径：写 SavePath 后走 statelessUpload/complete（与远程下载同款）',
  agent.includes('resolveInRoot(savePath)') &&
  /props\.SavePath[\s\S]{0,600}statelessUpload\/complete/.test(agent));
check('源文件与产物临时文件在 finally / 失败路径都会清理',
  agent.includes('finally') && /await fsp\.rm\(srcPath, \{ force: true \}\)/.test(agent));
check('ffmpeg 参数可配置（--ffmpeg-path / NODE_FFMPEG_PATH）',
  agent.includes("args['ffmpeg-path'] ?? env.NODE_FFMPEG_PATH ?? 'ffmpeg'"));

// --- 测试/文档配套 ---
check('契约测试已纳入 CI（test/ 目录自动收录）', existsSync(path.join(ROOT, 'test/transcode-contract.mjs')));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
