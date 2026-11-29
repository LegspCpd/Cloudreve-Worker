# 待命的前端补丁

这个目录**不参与构建**，`scripts/fetch-frontend.mjs` 不会读它。放的是后端已经支持、
官方前端没有界面、但暂时不动前端包的那几个入口。

改一次前端包的代价：推分支 → CI 出三个包 → 换 `frontend/` → 重建 EO 产物 → 合 main。
二十分钟起步，已经部署的实例还得再部署一遍。所以能靠后端解决的都不进这里。

## 可写分享：差两行前端

后端是通的：`props.writable` 在库里、`fs.ts` 的写方法全过 `assertShareWritable`、
上传会话认 `cloudreve://…@share` 的父目录。分享设置里那个「允许访客上传与编辑」开关
（`frontend-patches/.../ShareSetting.tsx`）也早就在包里。

但**访客打开可写分享页，还是看不到上传按钮**。原因在官方前端硬编码了两处属主判断：

`src/component/FileManager/ContextMenu/useActionDisplayOpt.ts`

```ts
// 第 120 行：新建文件夹 / 上传
display.showCreateFolder = parentCap.enabled(NavigatorCapability.create_file) && parent.owned;

// 第 143 行：重命名 / 删除 / 移动
let updatable = target.owned && parentUrl.fs() != Filesystem.share;
```

分享页里 `owned` 永远是 false（文件是属主的），`fs()` 又固定是 `share`，两行都过不去。
后端把 `owned` 改成 true 也不行，143 行还挡着。

要真放开，按下面改（`crUri` 已经在文件里 import 了）：

```ts
// 第 120 行
display.showCreateFolder =
  parentCap.enabled(NavigatorCapability.create_file) &&
  (parent.owned || new CrUri(parent.path).fs() == Filesystem.share);

// 第 143 行：只读分享的 capability 里没有 rename_file，能到这里就说明后端放开了
let updatable = parentUrl.fs() == Filesystem.share
  ? !!(target.capability && new Boolset(target.capability).enabled(NavigatorCapability.rename_file))
  : target.owned;
```

配套的后端逻辑在 `src/services/fs.ts` 的 `navigatorCapability` 的 `FileSystemType.Share`
分支：`if (this.activeShare?.writable) { flags.push(CreateFile, RenameFile, UploadFile, …) }`。
那段删掉，前端补丁就变成假的 —— 勾了也还是只读。

## 一、分享访问白名单的设置界面

后端支持 `props.acl = { users, groups }`（用法见 DEPLOY.md「分享与权限」），
现在只能调 API。要加界面的话，照 `ShareSetting.tsx` 里 `writable` 那段抄：

1. `src/api/explorer.ts`：`ShareResponse` 和 `ShareCreateService` 加
   `acl?: { users?: number[]; groups?: number[] }`
2. `src/component/FileManager/Dialogs/Share/ShareSetting.tsx`：加一个 Accordion，
   里面两个多选框（用户 / 用户组）
3. `src/redux/thunks/share.ts`：`req` 里带上 `acl: setting.acl`
4. `ShareDialog.tsx`：默认值回填 `share.acl`。注意 `share.info` 只对属主下发这字段

## 二、2FA 二次验证的验证码输入框

`reauth_2fa=1` 之后改密码、删账号要带 TOTP，但官方前端那两个表单没有输入框，
开了必失败，所以默认关着。要启用：

1. 改密码表单（`src/component/Pages/Setting/`）加一个六位数字输入框，值塞进 `two_fa_code`
2. 删除账号的确认框同理：`DELETE /api/v4/authn?two_fa_code=123456`

## 什么时候动这里

- 上游自己加了同款功能 → 用上游的，把这里的说明删掉
- 确实有人要用、又不想调 API → 按上面的步骤打进 `frontend-patches/`

改完记得跑 `node scripts/fetch-frontend.mjs --asset-name`，包名变了就得走完整发版流程。
