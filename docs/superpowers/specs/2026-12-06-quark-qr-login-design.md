# 夸克网盘扫码登录（桌面端）— 设计文档

日期：2026-12-06
范围：`apps/desktop`（主进程 + 契约）、`packages/desktop-ui`（`DriveTab` UI）、`packages/shared`（仅测试/类型引用，不改 provider 协议）
状态：设计已批准（2026-12-06）
关联：`docs/adr/0007-drive-native-provider.md`、`docs/superpowers/plans/2026-12-03-desktop-drive-wiring.md`

---

## 1. 意图与背景

现在 `本地播放 → 网盘文件` tab 添加夸克账号只有一条路：从浏览器 DevTools 复制 Cookie 再粘贴（`packages/desktop-ui/src/views/drive/DriveTab.vue:242-255`）。这条路能用，但第一次使用门槛高、复制容易漏 key、Cookie 失效后没有就地恢复的入口。

目标是把“添加夸克账号”变成：**点「扫码登录」→ 手机夸克 App 扫码 → 账号自动出现在列表并可直接浏览/播放**。用户全程不需要打开 DevTools，也不需要输入 Cookie。现有粘贴 Cookie 保留为兜底（协议失效、无密钥链、Tauri 壳等场景）。

百度网盘本期不做。原因：百度的干净登录路径是官方 OAuth，需要在百度网盘开放平台注册应用（API Key / Secret Key + 回调地址），与应用凭据和审核结果强绑定；用户决定先不引入这个前置依赖。百度后续提纲见 §9。

成功标准：全新安装 → 网盘文件 tab → 扫码 → 账号可用（浏览/搜索/播放），全程不碰浏览器开发者工具；重启应用账号仍在；扫码失败时有可读错误且能重试。

## 2. 目标 / 非目标 / 反目标

### 目标

1. 桌面端 `DriveTab` 支持夸克扫码登录，登录成功后复用现有账号存储、浏览、搜索、播放链路。
2. 支持用扫码**替换已选中账号**的过期凭据（账号 id 与名称不变），避免每次 Cookie 过期都新建一个死账号。
3. CAS 协议交互全部在主进程完成：Node fetch 无 CORS 限制、能读 `Set-Cookie`、能手动控制重定向与主机白名单。
4. 新能力走 `DesktopPlatform` 的强类型桥，不进 legacy `invoke` 白名单。
5. 粘贴 Cookie 路径保留，不因扫码而删除或降级。
6. 协议层可单测（注入 fetch / 时钟 / 账号保存 / 密钥链可用性），不依赖真机和真实扫码。

### 非目标

- 百度网盘 provider 与 OAuth 登录（本期不做；§9 留提纲）。
- 移动端 / Tauri 壳的扫码登录（能力探测缺席即隐藏，不写桩）。
- UC 网盘登录（同一 CAS 家族、不同 profile；本期不接）。
- 把 `DriveProvider` 的 list/search/resolveStream 搬进主进程（渲染层仍按现有方式持有运行时 credential）。
- 多账号并发扫码（同一时刻只保留一个扫码会话）。

### 反目标

- QR token、Cookie、`service_ticket` 出现在日志、URL query（媒体/浏览器）、localStorage 或错误文案。
- 渲染层直接请求 `uop.quark.cn` / `pan.quark.cn` 完成交换（CORS + `Set-Cookie` 都不可用）。
- 密钥链不可用时降级明文保存账号。
- 扫码失败时静默回退或假装成功；必须给出可读错误并允许重试。
- 破坏现有 Cookie 粘贴、账号删除、代理播放、m3u8 重写行为。

## 3. 现状与约束（已核对代码）

- `packages/shared/src/drive/types.ts`：`DriveAccount.credential` 就是完整 Cookie 字符串；`DriveProvider` 只有 `list/get/search/resolveStream`；`DriveStream.headers` 由 `drive-media-service.js` 注入到上游请求。
- `packages/shared/src/drive/providers/quark.ts`：已有 `isValidQuarkCookie()`（要求 `__pus` + `__uid` 或 `__kps`）和列表/取链/播放协议；**本期不改**。
- `apps/desktop/electron/drive-account-store.js`：safeStorage 注入式加密落盘、写串行化、损坏恢复 `reset()`。
- `apps/desktop/electron/main.js:538-591`：已有 `zplayer-drive:accounts:*` 与 `zplayer-drive:stream:register` IPC；preload 走具名方法（`preload.cjs:85-89`），不是 legacy 通道。
- `packages/desktop-ui/src/platform/types.ts`：`DesktopPlatform.drive?` 已存在；`DesktopCapabilities` 按 preload 方法存在性探测。
- `packages/desktop-ui/src/views/drive/DriveTab.vue`：账号表单 + 浏览/搜索/播放；`bridge` 缺席时整页降级。
- `qrcode@1.5.4` 已是 `apps/desktop` 与 `packages/desktop-ui` 依赖，可直接生成二维码 data URL。
- 端口账本无需新增：扫码只做外部 HTTPS 请求，不监听本地端口。
- 约束：`packages/desktop-ui/src` 与 `packages/shared/src` 禁止直接使用 `electronAPI` / `@tauri-apps/*`（`pnpm verify:desktop-platform`）。
- 约束：代码注释用中文；新功能禁止 `legacy.invoke`；安全能力只绑 `127.0.0.1`（本功能不新增本地服务）。

## 4. 方案选择

### A. 主进程 CAS 扫码服务（选型）

新增 `apps/desktop/electron/quark-auth-service.js`，主进程完整执行 BoxPlayer 已验证的 CAS 流程，成功后直接调用现有 `driveAccountStore.save()`。渲染层只负责展示二维码和轮询状态。

- 优点：Node fetch 无 CORS；能读 `Set-Cookie` 与手动重定向；Cookie 交换不过渲染层；协议逻辑可注入依赖单测；不新增本地端口；与 `drive-media-service` “主进程承担受限网络能力”的既有模式一致。
- 缺点：只覆盖 Electron；Tauri/mobile 以后需要各自实现；CAS 协议是逆向事实，存在变更风险（用 Cookie 粘贴兜底）。
- 选择理由：用户明确选择 A；安全边界与可测性最好；不扩大通用网络桥的攻击面。

### B. 弹登录 BrowserWindow（未选，保留为降级路线）

打开 `pan.quark.cn` 登录页，用户扫码/密码登录，主进程从 Electron `session.cookies` 取 `__pus/__uid/__kps` 拼凭据。

- 优点：不逆向 CAS；验证码、风控、协议变更都交给官方页面。
- 缺点：多一个窗口与生命周期；登录页受代理/网络影响；自动化测试难；产品感更像网页壳。
- 结论：不作为 v1 主路径；当 CAS 端点失效且短期无法跟随时，作为降级方案另立计划。

### C. 共享域协议 + 通用 raw HTTP 桥（未选）

协议放 `packages/shared/src/drive`，渲染层通过新桥发起请求并读取原始响应头。

- 优点：协议逻辑跨端复用、单测方便。
- 缺点：需要扩一个通用 raw 请求桥（安全面变大）；渲染层处理 `Set-Cookie`；mobile 的 `uni.request` 仍读不到 `Set-Cookie`，跨端收益不成立；为单个 provider 不值得。
- 结论：不做。

## 5. 详细设计

### 5.1 CAS 协议（事实来源：BoxPlayer 的 `quark-qrcode-login.ts`，按 zplayer 领域接口重写）

常量（全部写死在服务模块，不做用户配置）：

| 项 | 值 |
|---|---|
| CAS base | `https://uop.quark.cn/cas/ajax` |
| client_id | `532` |
| 二维码内容 | `https://su.quark.cn/4_eMHBJ?token=<urlencoded>&client_id=532&v=1.2&uc_param_str=` |
| 请求 UA | `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36` |
| Referer | `https://pan.quark.cn/` |
| 换取 Cookie 的落点 | `https://pan.quark.cn/account/info?st=<service_ticket>&fr=pc&platform=pc` |
| 允许重定向的主机 | `pan.quark.cn`、`quark.cn`、`uop.quark.cn`（精确 host 或点后缀，仅 HTTPS） |
| Cookie 采集 key | `__pus`、`__uid`、`__kps`、`__ktd`、`__puus`、`_UP_A4A_11_`、`_UP_D_` |
| 必含 key | `__pus` 且（`__uid` 或 `__kps`） |
| 单次请求超时 | 15000ms |
| 扫码会话有效期 | 120s（UI 倒计时；到期置 `expired`） |
| 轮询间隔 | 2000ms（UI 侧控制；服务端不强制） |

流程：

1. `GET {casBase}/getTokenForQrcodeLogin?client_id=532&v=1.2&request_id=<random>&uc_param_str=`
   - 读 `data.members.token`，缺失则本次扫码启动失败。
2. 生成二维码内容（上表模板），返回给渲染层；渲染层用 `qrcode` 画成图片。
3. `GET {casBase}/getServiceTicketByQrcodeToken?client_id=532&v=1.2&request_id=<random>&token=<token>&uc_param_str=` 轮询：
   - `status === 2000000` 且 `data.members.service_ticket` 非空 → `confirmed`，进入第 4 步。
   - `status === 50004002` 或 message 命中 `/expire|invalid|过期|失效/i` → `expired`，删除会话。
   - 其余（含 `50004001 Query result is empty`）→ `waiting`。
   - `scanned` 状态保留在类型里但本期不产出：BoxPlayer 的 CAS 轮询不区分“已扫未确认”，不做臆测。
4. `GET {accountInfoUrl}`，`redirect: 'manual'`，最多 6 跳：
   - 每一跳先校验：仅 HTTPS、host 必须在允许列表（精确或点后缀）、否则整次交换失败（不跟随、不带 Cookie）。
   - 吸收每一跳的 `Set-Cookie` 到内存 jar：
     - 非空值直接覆盖（后到者赢）；
     - 空值 + `Max-Age<=0` 或 `Expires` 已过 → 删除该 key；
     - 空值但没有删除标记 → 忽略，不能清掉前面拿到的有效值。
   - 3xx + `Location` → `new URL(location, 当前URL)` 继续；非 3xx 或无 Location → 结束。
5. 按采集 key 顺序拼 `k=v; k=v`，校验必含 key；缺失 → 交换失败（提示“扫码登录返回的凭据不完整，请重试或改用粘贴 Cookie”）。
6. 调 `driveAccountStore.save({ id: accountId?, provider: 'quark', name: 用户填的名称或该账号原名称, credential: cookie })`，返回不含 credential 的账号信息。`id` 缺省时 store 生成新 UUID；传入 `accountId` 时覆盖同一账号（重新扫码续期），名称沿用原账号。

### 5.2 主进程服务 `apps/desktop/electron/quark-auth-service.js`

采用可注入工厂，便于 vitest 直测；模块级单例给 IPC 用。

```js
export function createQuarkAuthService(deps) {
  // deps: { fetchImpl, now, randomId, saveAccount, canPersist, requestTimeoutMs? }
  return {
    start({ name, accountId } = {}): Promise<
      | { ok: true, sessionId: string, qrContent: string, expiresAt: number }
      | { ok: false, error: string }
    >
    poll(sessionId: string): Promise<
      | { ok: true, status: 'waiting' | 'confirmed' | 'expired', account?: { id, provider, name } }
      | { ok: false, error: string, terminal?: boolean }
    >
    cancel(sessionId: string): { ok: true }
    stop(): void
  }
}
```

实现要点：

- `start()` 先调注入的 `canPersist()`（生产实现 = `safeStorage.isEncryptionAvailable()`）；不可用直接返回 `{ ok: false, error: '系统密钥链不可用，无法保存账号；请修复系统密钥链或改用粘贴 Cookie' }`，**不请求 CAS、不显示二维码**，避免用户扫完才发现存不了。
- 会话表 `Map<sessionId, { token, createdAt, expiresAt, busy, cancelled, controller }>`；`start()` 先 `stop` 掉旧会话（同一时刻只一个扫码）。
- `start({ name, accountId })` 把 `name` 与 `accountId` 存进会话；`accountId` 只在 `confirmed` 保存时透传，决定“新增”还是“覆盖当前账号”。
- `sessionId` 用 `crypto.randomUUID()`；QR token 不写日志。
- `poll()`：
  - 会话不存在（已取消 / 已过期 / 已确认）→ `{ ok: false, error: '二维码已取消或过期，请重新获取' }`。
  - 超过 `expiresAt` → 删除会话，返回 `{ ok: true, status: 'expired' }`（UI 显示刷新按钮）。
  - `busy` 保护：上一次轮询未完成时，同一会话的并发 `poll` 直接返回 `{ ok: true, status: 'waiting' }`，避免重复请求上游。
  - **瞬时网络错误**（超时、DNS、429、5xx、非 JSON）→ **保留会话**，返回 `{ ok: false, error, terminal: false }`；UI 只提示并继续轮询，直到用户取消或过期。只有协议明确 `expired`、用户取消、或交换/保存失败才删除会话。
  - `confirmed` 时做交换 + 保存；成功返回账号信息并删除会话；交换/保存失败 → 删除会话并返回 `{ ok: false, error: 可读中文, terminal: true }`（UI 停止轮询并提示重试/改用粘贴 Cookie）。**`terminal` 是 UI 区分“继续轮询”与“已死”的唯一判据**——两种失败都带 `ok:false`，没有这个字段 UI 会把已删除的会话无限轮询下去。
  - `cancelled` 会话的 `poll` 一律返回“已取消”，不发起上游请求。
- `cancel(sessionId)`：设置 `cancelled = true` 并 `AbortController.abort()` 中断在途请求；交换/保存阶段每个 await 之后检查 `cancelled`，已取消则**不落盘**。返回 `{ ok: true }`（不存在也返回 ok，幂等）。
- 保存失败时不能留会话反复触发保存；错误文案区分“凭据不完整”“保存账号失败（系统密钥链不可用）”。
- 所有对外方法 `try/catch`，永不把异常抛给 `ipcMain`；错误文案不含 Cookie / token / `service_ticket`。
- `stop()` 中断全部在途请求并清空会话表；`main.js` 在 `will-quit` 调用，避免退出前还有轮询挂着。
- 请求体读取上限 64KB，非 JSON/超限直接失败。
- 只在主进程使用 `node:https` 或 Electron 自带 Node fetch；不新增依赖。

### 5.3 平台契约与 IPC

`packages/desktop-ui/src/platform/types.ts` 增加：

```ts
export interface DesktopDriveAccountInfo {
  id: string
  provider: string
  name: string
}

export type QuarkQrLoginStatus = 'waiting' | 'confirmed' | 'expired'

export interface DesktopDriveAuthBridge {
  /** accountId 存在 = 重新扫码覆盖该账号；缺省 = 新增账号。 */
  startQuarkLogin(input: { name?: string, accountId?: string }): Promise<
    { ok: true, sessionId: string, qrContent: string, expiresAt: number } | { ok: false, error: string }
  >
  pollQuarkLogin(sessionId: string): Promise<
    | { ok: true, status: QuarkQrLoginStatus, account?: DesktopDriveAccountInfo }
    | { ok: false, error: string, terminal?: boolean }
  >
  cancelQuarkLogin(sessionId: string): Promise<{ ok: boolean }>
}
```

- `DesktopPlatform` 增加可选 `driveAuth?: DesktopDriveAuthBridge`。
- `DesktopCapabilities` 增加 `driveAuth?: boolean`。
- `apps/desktop/src/platform/electron.ts`：按 preload 方法存在性设置 `capabilities.driveAuth`；仅当三个方法存在时条件展开返回 `driveAuth`，不在浏览器/缺方法环境产出空壳对象。
- `apps/desktop/src/types/electron.d.ts`：声明三个方法。
- `apps/desktop/electron/preload.cjs`：追加 `startQuarkLogin(input)`、`pollQuarkLogin(sessionId)`、`cancelQuarkLogin(sessionId)`，直接 `ipcRenderer.invoke`，不进 legacy 白名单。
- `apps/desktop/electron/main.js`：
  - 在 `driveAccountStore` 之后创建 `createQuarkAuthService({ fetchImpl: fetch, saveAccount: input => driveAccountStore.save(input), canPersist: () => !!safeStorage?.isEncryptionAvailable?.() })`。
  - 注册 `zplayer-drive:auth:start` / `zplayer-drive:auth:poll` / `zplayer-drive:auth:cancel`，统一 `try/catch → { ok: false, error }`；`poll` 的 catch 额外带 `terminal: true`。
  - `will-quit` 时 `stop()`。
- Tauri 适配器不实现 `driveAuth`；`capabilities.driveAuth` 缺席，UI 自动退回粘贴 Cookie。

### 5.4 UI（`packages/desktop-ui/src/views/drive/DriveTab.vue`）

账号面板改为两种添加方式，默认扫码：

```
网盘账号
[ 扫码登录 ] [ 粘贴 Cookie ]          ← 分段按钮，默认扫码
名称（可选）：[夸克主号]                ← 扫码进行中禁用
┌────────────────────────────┐
│        [ 二维码图片 ]       │       ← 仅扫码模式
│  用夸克 App 扫描二维码登录    │
│  二维码 1:47 后失效           │
│  [刷新二维码]（过期时出现）   │
└────────────────────────────┘
提示：扫码后账号自动保存；失败可改用粘贴 Cookie。

已保存账号：
[ Q ] 夸克主号        [重新扫码]
```

状态机：

| 状态 | 触发 | UI |
|---|---|---|
| `idle` | 初始 / 取消 | 显示「扫码登录」按钮 |
| `starting` | 点击扫码 | 按钮禁用，显示“获取二维码…” |
| `waiting` | `start` 返回 | 显示二维码 + 倒计时，每 2s `poll` |
| `expired` | `poll` 返回 expired / 倒计时到 0 | 二维码置灰，显示「刷新二维码」 |
| `confirmed` | `poll` 返回 confirmed | 关闭扫码区，`refreshAccounts()`；新增时选中新账号，替换时保持当前 `activeId`；提示“已登录「名称」” |
| `error` | `start` 返回 `ok:false`，或 confirmed 后交换/保存失败 | 显示错误 + 「重试」/「改用粘贴 Cookie」 |

实现约定：

- 轮询 `setInterval(2000)` + `polling` 哨兵防止重入；`confirmed` / `expired` / 取消 / 组件卸载 / 切账号时 `clearInterval` 并 `cancelQuarkLogin(sessionId)`。
- **poll 瞬时错误不进入 `error`**：`ok:false` 且 `terminal !== true` 时只在 `hint` 里提示（如“网络波动，重试中…”），继续轮询到过期或成功；`start` 失败、或 confirmed 后交换/保存失败（`terminal: true`）才停轮询并显示错误。
- 二维码用 `qrcode` 的 `toDataURL(qrContent)` 生成，本组件内 `<img>` 展示；不把二维码内容发往任何第三方图片服务。
- 倒计时以 `expiresAt - Date.now()` 每秒刷新；到 0 立即清理轮询并显示刷新。
- 账号名称：输入框可选，默认“夸克账号”；扫码流程开始后禁用，避免扫完才发现名称没生效。替换账号时使用原账号名，不读输入框。
- 「重新扫码」入口：已选中账号旁显示按钮，调 `startQuarkLogin({ accountId: active.id, name: active.name })`；成功后凭据覆盖同一 id，账号列表不新增条目。**「刷新二维码」必须复用上一次 start 的目标（accountId + name）**，否则“替换过期凭据”会退化成“新增账号”。
- 保存由主进程完成，UI 成功后重新拉 `listAccounts()`，不做本地拼接。
- 能力门控：`platform.capabilities.driveAuth && platform.driveAuth` 缺一不可；任一不满足时隐藏「扫码登录」，只显示现有 Cookie 表单，并保留 `bridge` 缺席时的整页降级文案（Tauri 壳可能带对象但 capability 为 false）。
- Cookie 表单保留，文案改为“扫码失败或使用旧凭据时，可粘贴 Cookie（__pus=…; __uid=…; __kps=…）”；`addAccount()` 逻辑不动。
- 切换账号 / 删除账号与扫码互斥：开启扫码时禁用账号切换；新增成功自动切到新账号，替换成功保持当前账号。
- 样式沿用 `.dt-*` token；新增 QR 面板类名统一前缀 `dt-qr-*`，不抽公共样式（本期不做样式重构）。

### 5.5 数据流

```
用户点「扫码登录」（或「重新扫码」）
  → renderer: startQuarkLogin({ name, accountId? })
  → preload → ipcMain 'zplayer-drive:auth:start'
  → main quark-auth-service: canPersist 前置检查 → GET CAS getTokenForQrcodeLogin
  → 返回 { sessionId, qrContent, expiresAt }
renderer 每 2s: pollQuarkLogin(sessionId)
  → main: GET CAS getServiceTicketByQrcodeToken
       waiting → 原样返回
       confirmed → GET pan.quark.cn/account/info?st=...（手动 302 + Set-Cookie jar）
                    → driveAccountStore.save({ id: accountId?, provider:'quark', name, credential })
                    → 返回 { status:'confirmed', account:{id,provider,name} }
renderer: refreshAccounts() → listAccounts() 拿到完整账号（含 credential）→ 现有 provider 浏览/播放
播放：provider.resolveStream → drive-media-service（不变）
```

## 6. 文件清单

| 文件 | 变更 |
|---|---|
| `apps/desktop/electron/quark-auth-service.js` | 新增：CAS 扫码协议 + 会话 + 交换 + 保存 |
| `apps/desktop/electron/quark-auth-service.test.js` | 新增：注入 fetch 的协议/状态/安全单测 |
| `apps/desktop/electron/main.js` | 注册服务与 3 个 IPC；退出清理 |
| `apps/desktop/electron/preload.cjs` | 3 个具名方法 |
| `apps/desktop/src/types/electron.d.ts` | 3 个方法声明 |
| `apps/desktop/src/platform/electron.ts` | `driveAuth` 适配 + capability 探测 |
| `apps/desktop/src/platform/electron.test.ts` | 桥存在性/方法转发用例 |
| `packages/desktop-ui/src/platform/types.ts` | `DesktopDriveAuthBridge` / `driveAuth` 能力 |
| `packages/desktop-ui/src/views/drive/DriveTab.vue` | 扫码 UI + 轮询状态机 + 能力门控 |
| `packages/desktop-ui/src/views/drive/DriveTab.test.ts` | 扫码状态流转/失败重试/无能力降级 |
| `docs/adr/0007-drive-native-provider.md` | 待办“扫码登录”标记为已设计/已实现后更新 |
| `GLOSSARY.md` | 如新增术语（扫码会话）再补 |

不改：`packages/shared/src/drive/providers/quark.ts`、`drive-media-service.js`、`drive-account-store.js`、端口账本。

## 7. 测试策略

### 7.1 主进程服务单测（`quark-auth-service.test.js`，注入 fetch）

1. `start`：token 缺失 → `{ok:false}`；成功后 `qrContent` 含 token 与 client_id，`expiresAt ≈ now+120s`。
2. `start`：`canPersist()` 返回 false → `{ok:false, error}`，不请求 CAS，不创建会话。
3. `poll`：50004001 → waiting；50004002 → expired；message 含“过期” → expired；2000000 + ticket → confirmed。
4. 交换：302 链两跳，jar 吸收 `__pus/__uid/__kps`，拼出的 credential 含全部 key，`saveAccount` 收到正确 provider/name。
5. 交换：`Set-Cookie` 空值 + `Max-Age=0` 删除；空值无删除标记忽略；后到的非空值覆盖。
6. 交换：重定向到非白名单 host / http: → `{ok:false}`，不发后续请求，不保存。
7. 交换：缺 `__pus` 或 `__uid` → 凭据不完整错误，不保存。
8. `poll` 超时（`expiresAt` 已过）→ expired 且会话删除。
9. 并发 poll：第一次未返回时第二次直接 waiting，上游只请求一次。
10. poll 遇到 5xx / 超时 → `{ok:false}` 但**会话保留**，下一次 poll 仍可正常走。
11. `cancel` 后 poll → “已取消或过期”，不发起上游请求。
12. 交换进行中 `cancel` → 不保存账号（`saveAccount` 未被调用），返回已取消。
13. `start` 第二次会停掉第一次会话。
14. `accountId` 传入时 `saveAccount` 收到同一 id 与原 name；不传时 id 为空（由 store 生成）。
15. `saveAccount` 抛错 → `{ok:false, error}`，会话删除，错误文案不含 cookie。
16. 错误对象/日志中不出现 `__pus` 值、QR token、`service_ticket`。

### 7.2 桥与 UI 测试

- `electron.test.ts`：preload 有 `startQuarkLogin` 时 `capabilities.driveAuth=true`，三个方法转发到对应具名 API；无方法时 false。
- `DriveTab.test.ts`（扩展 fake platform）：
  - 有 `driveAuth`：点扫码 → 调 `startQuarkLogin` → 显示二维码 img 与倒计时；
  - poll 返回 waiting → 保持；confirmed → 调 `refreshAccounts` 并选中新账号；
  - 选中账号点「重新扫码」→ `startQuarkLogin` 带 `accountId` + 原 name；confirmed 后账号列数不变、`activeId` 不变；
  - poll 返回 `ok:false, terminal:false`（瞬时错误）→ 仍继续轮询，显示提示而不进入错误终态；
  - poll 返回 `ok:false, terminal:true`（交换/保存失败）→ 停轮询，显示错误终态；
  - expired → 显示「刷新二维码」，再点会重新 `start`；
  - `start` 返回 `ok:false` → 显示错误，不破坏现有 Cookie 表单；
  - 无 `driveAuth` → 不显示扫码按钮，Cookie 表单仍可用。
- 回归：`pnpm --filter @zplayer/desktop-ui test -- views/drive/DriveTab.test.ts views/drive/useDriveBrowser.test.ts`；`pnpm --filter zplayer-desktop test -- electron/quark-auth-service.test.js electron/drive-media-service.test.js electron/drive-account-store.test.js`。

### 7.3 真机验证（必须真 Electron + 真手机扫码）

1. 全新安装 → 网盘 tab 默认显示扫码登录，二维码可扫。
2. 手机夸克 App 扫码确认 → 2s 内账号出现在列表，默认名称正确。
3. 重启应用 → 账号仍在（`userData/drive-accounts.json` 为 `enc:` 前缀），可直接浏览。
4. 浏览根目录 → 子目录 → 搜索 → 播放 mp4（Range/seek 正常）。
5. 扫描后不确认放置 2 分钟 → UI 显示过期 → 点刷新出新的二维码 → 再扫成功。
6. 关闭扫码面板 / 切账号 → 轮询停止，主进程会话被取消（再 poll 返回已过期）。
7. 断网或 CAS 返回异常 → 显示可读错误，Cookie 粘贴路径仍可用。
8. 删除账号后再扫码新增，代理播放不串旧凭据。
9. Cookie 过期后点已选中账号的「重新扫码」→ 账号 id、名称不变，旧凭据被覆盖；浏览/播放恢复。
10. 扫码等待中短暂断网 → 只提示不中断；恢复网络后同一二维码仍能扫成功。

## 8. 风险与降级

- **CAS 协议失效**：`service_ticket → cookie` 的兑换是 BoxPlayer 注释里明确的脆弱点。兜底 1：保留粘贴 Cookie。兜底 2：另立计划做 BrowserWindow 登录页取 cookie（方案 B）。
- **二维码 token 泄漏**：token 只用于本轮扫码，有效期短；渲染层必然可见 `qrContent`；主进程不写日志、不进错误文案、不进账号文件。
- **密钥链不可用**：`start()` 前置检查 `safeStorage.isEncryptionAvailable()`，不可用直接拒绝并提示改用粘贴 Cookie（粘贴路径最终保存时也会被 store 拒绝）；任何路径都不降级明文。
- **上游限频**：轮询固定 2s + 单会话 + busy 哨兵；不在主进程加更短间隔。
- **多账号**：同一时刻只允许一个扫码；`start` 自动废弃旧会话，避免两个二维码互串。
- **渲染层凭据边界**：扫码交换不过渲染层；但成功后 `listAccounts()` 仍会把 credential 交给渲染层供现有 provider 使用——这是既有架构，本期不改，不在 spec 里假装解决。

## 9. 后续（百度网盘 OAuth 提纲，本期不做）

- 路径：百度网盘开放平台注册应用 → `https://openapi.baidu.com/oauth/2.0/authorize`（浏览器授权，可扫码/账号登录）→ 本地回环回调拿 `code` → `https://openapi.baidu.com/oauth/2.0/token` 换 `access_token + refresh_token` → `safeStorage` 落盘 → provider 所有 xpan 请求带 `access_token`，播放 dlink 带 `User-Agent: pan.baidu.com` / `Referer`。
- 前置依赖：开发者应用审核（API Key/Secret + 回调地址）；个人开发者网盘权限可能需申请。
- 备选：手动填 RefreshToken（不是 Cookie，但仍是手工凭据）；Alist 桥（Alist 自己也要 RefreshToken）。
- 触发条件：应用凭据可用 + 用户确认要做，再另立 spec；本期 `DriveProviderId` 保持只有 `quark`。

## 10. 留给实现者的决定

- 扫码会话的 UI 文案与倒计时格式；二维码图片尺寸与深色主题对比度。
- 主进程服务内部函数拆分方式；是否把 host 白名单/Set-Cookie 吸收抽成独立纯函数（建议抽）。
- `will-quit` 之外的清理时机（如 app 进入后台）不做强制要求。
- 是否在账号名输入框为空时用 CAS 返回的账号信息命名：本期没有稳定昵称来源，默认“夸克账号”。

## 11. Builder check 后定下的事项（设计者决定，可复核）

用户已确认：**扫码支持替换当前账号**（`startQuarkLogin({ accountId, name })`，覆盖同一 id）。其余 5 个 reviewer 问题按下面处理，实现时不需要再猜：

1. **不额外调 drive API 验证扫码交换的 Cookie。** CAS 兑换出来的就是网盘自己签发的会话，再在主进程复制一份 `provider.list` 协议只为探活不值得；保存后首次浏览若 401/403，`DriveTab` 现有 `hint` 错误会显示，用户可删号重扫。粘贴 Cookie 的探活逻辑保持不变。
2. **Cookie jar 是“按 key 的朴素 Map”，不做 domain/path 作用域。** 交换链限定在 quark host，且只采集固定 key 列表（§5.1），与 BoxPlayer 已验证实现一致；单测锁定这个简化行为，不引入 cookie 域模型。
3. **poll 瞬时错误不清会话。** 只有协议 `expired`、用户取消、交换/保存失败才删会话；UI 对 `ok:false` 只提示并继续轮询（§5.4）。
4. **账号名在扫码期间冻结。** 新增读取开始前输入框的值；替换沿用原账号名，不读输入框。避免“扫完才发现名称没生效”。
5. **密钥链不可用时 `start()` 前置拒绝。** 复用 `safeStorage.isEncryptionAvailable()` 作为注入依赖，不新增平台桥字段；用户不会扫完才被告知存不了。
</content>
