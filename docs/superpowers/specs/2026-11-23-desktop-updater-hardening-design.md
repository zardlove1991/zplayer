# DESKTOP-UPDATER-HARDENING-SPEC — 桌面端更新检查加固（Electron + Tauri 双壳）

> 状态：定稿待实施（代码由用户自行编写，本文档为零设计决策的执行依据）
> 日期：2026-11-23 · 分支：main · 验证基线：electron-updater 6.8.9 / builder-util-runtime 9.7.0
> 参考实现：MangoDisk（harry0703/MangoDisk，Tauri 2）的 app-update 分层：store 拥有状态机、service 薄包装
> 范围：P0×3 + P1×5；双壳边界修正为「状态机一份（共享 store）、壳两份薄适配」

## 1. Context

桌面端更新检查对标 MangoDisk 后确认三类缺陷：

1. **失败是死胡同**：下载/安装失败 → `state='error'` → 顶栏 + 侧栏更新入口同时消失（pending 数组只认 available/downloading/downloaded），无重试按钮。
2. **自动检查失败打扰用户**：启动自动检查与手动检查不分流，网络失败也广播 error 显示在关于页。
3. **国内下载卡**：默认 feed 指向 GitHub `zplayer-release`，release 资产走 `objects.githubusercontent.com`，国内限速成几 KB/s；electron-updater 的超时只认「完全无流量」（60s socket 不活动超时），低速爬行永远不报错。

本轮把失败变成一等公民（每个失败回滚到可操作态 + failureStage + 重试），补齐超时/字节进度/停滞 watchdog，并把更新通道迁到 CF R2 自建 feed 根治国内下载卡。**架构约束：zplayer 是 Electron + Tauri 双壳共享 desktop-ui 渲染层，状态机必须落在共享 store，壳只做薄适配**——否则 Tauri 未来接更新器时要重抄一遍逻辑，重演 m3u8 三处副本漂移那类幻影 bug。

## 2. Current State（2026-11-23 验证）

| # | 事实 | 证据 |
|---|------|------|
| 1 | 下载失败 → error 死胡同 | `apps/desktop/electron/update-service.js:153` |
| 2 | 顶栏/侧栏入口 error 态消失 | `packages/desktop-ui/src/components/TopBarUpdate.vue:13`、`Sidebar.vue:21`（同一 pending 数组） |
| 3 | `app.isQuitting = true` 是死代码 | `update-service.js:180`；main.js 用模块级 `isQuitting`（1229/1866 行），全仓无人读 `app.isQuitting` |
| 4 | quitAndInstall 时序：同步 spawn → 返回 true 即 `setImmediate(app.quit)`；返回 false 则重置 `quitAndInstallCalled` 可重试 | electron-updater 6.8.9 `BaseUpdater.js:13-27,43-67` |
| 5 | 安装文件丢失 → 内置同步守卫 dispatchError + 返回 false（应用不退出，可恢复） | `BaseUpdater.js:49-52` |
| 6 | UAC 取消发生在 spawn 成功之后 → 应用已退出，本会话不可恢复 | `NsisUpdater.js:101-146`（本轮已知限制，P2 passive 解耦） |
| 7 | 下载路径无总超时；默认 60s **socket 不活动**超时，任何字节流动都重置 | `builder-util-runtime@9.7.0/out/httpExecutor.js:141,269,278-284`；`electronHttpExecutor.js:18-25` 未传 timeout |
| 8 | 4 处各建 composable 实例，checking 守卫每实例一份 | `App.vue:108` / `TopBarUpdate.vue` / `Sidebar.vue` / `AboutSettings.vue` |
| 9 | 自动/手动检查不分流 | `App.vue:204-208` → `checkForUpdates()` 无 manual 概念 |
| 10 | 进度只有 percent；ProgressInfo 实际含 transferred/total 未转发 | `update-service.js:85-92` |
| 11 | 主进程更新服务零测试 | `apps/desktop/electron/` 无 update 测试；渲染层仅 `useAppUpdater.test.ts` |
| 12 | Tauri 壳 `capabilities.updater=false`，桥为 `unsupported()` 桩（**抛** DesktopPlatformError） | `apps/desktop-tauri/src/platform/tauri.ts:23,35-38,268-275` |
| 13 | macOS 自动更新当前不可用：`identity:"-"`（ad-hoc）+ 仅 dmg target；Squirrel.Mac 要求 Developer ID + zip | `apps/desktop/package.json` mac 段；`release.yml:288` 明确接受 adhoc 为 zyfun-compatible mode |
| 14 | Tauri 壳关于页显示硬编码假版本 `1.1.1` | `AboutSettings.vue:24`；currentVersion 唯一来源是 Electron 主进程填的 payload |
| 15 | 更新状态消费方仅 desktop-ui 四处；pet/lyric/TV/Tauri 壳无其他消费 | 全仓 grep `useAppUpdater\|update:check` 验证 |
| 16 | latest*.yml 的 files[].url 为相对文件名 | `apps/desktop/release/latest-mac.yml` 实样（`ZPlayer-1.1.8.dmg`） |
| 17 | 发布流水线：tag → draft → 矩阵构建 → gh release upload → publish；build 命令 `--publish never` | `.github/workflows/release.yml`；`apps/desktop/package.json:11-12` |
| 18 | preload 通用 `invoke(channel, data)`，`update:` 前缀已在 invoke/push 双白名单 | `apps/desktop/electron/preload.cjs:24,46,151-154` |

## 3. 架构决策：状态机所有权（本轮核心）

**决策**：全部更新状态机（回滚、failureStage、manual/auto 分流、超时 race、代数守卫、停滞 watchdog、busy/pending）落在 `packages/desktop-ui/src/stores/app-update.ts`（Pinia，双壳共享）。Electron 主进程退化为薄壳：electron-updater 接线 + **原始事实转发** + 壳专属守卫（portable/dev/feed）。Tauri 未来接更新器时只写薄映射，状态机白拿。

**为什么不在主进程**（否决 v2 方案的理由）：主进程状态机是壳专属业务逻辑，Tauri 接入必须重抄 → 双壳漂移风险；违背 desktop-ui「共享渲染层 + 薄壳适配」边界哲学（`pnpm verify:desktop-platform` 强制的那套）；参考实现 MangoDisk 恰是 store 拥有状态机、service 薄包装。

**核心不变式**：

- **main = 原始事实，store = 派生 UX 态**。主进程 error 事件 payload 携带 `{ state: <失败时所处的操作态>, error: msg }`，**不再把 state 改写成 'error'**。store 按原始态推断失败阶段并派生 UX 态。
- **重绑/刷新重新派生**：`status()` 返回主进程原始态，store `apply()` 重新派生，任何时刻刷新结果一致。
- **capability 门控先于任何桥调用**：Tauri 桩会抛错，store 所有 action 第一步检查 `getDesktopPlatform().capabilities.updater`。

### 3.1 失败阶段推断矩阵（store apply 内，唯一真相）

payload.error 非空时，按 payload.state 推断：

| payload.state（原始） | 派生 UX 态 | failureStage | 备注 |
|---|---|---|---|
| `downloading` | `available` | `download` | 清停滞定时器；入口保留 |
| `downloaded` | `downloaded` | `install` | installing 瞬态复位；应用未退出 |
| `checking` | manual ? `error` : `idle` | null | 防御行（主进程已抑制 check 阶段 error 广播，正常不出现） |
| 其他（含 `idle`/缺失） | `idle`，error='' | null | 静默：check 失败后的陈旧载荷（refresh 重派生）；manual 可见性由 check() 返回值路由保证 |

payload.error 为空 → 正常字段合并；`downloaded` 态清停滞定时器 + installing 复位；进度 payload 重置停滞定时器。

### 3.2 迟到事件守卫与 apply 路由优先级（store 内，防超时/回滚后被旧事件污染）

| 守卫 | 置位 | 清空 |
|---|---|---|
| `activeCheckGen: number \| null` | check() 开始（gen 递增） | check settle（成功/失败/超时），仅当 `activeCheckGen === gen` 时清 null |
| `downloadActive: boolean` | download() 开始（同时复位 stalledByWatchdog） | downloaded settle / 下载失败回滚 / cancel / watchdog 触发 |

**apply(p) 路由优先级（onEvent 路径，顺序写死）**：

1. **p.error 非空（失败载荷）**：
   - `p.state==='checking'` → 要求 `activeCheckGen!==null`，否则丢弃；按 checkManual 路由（§3.1）。
   - `p.state==='downloading'` → 要求 `downloadActive===true`，否则丢弃（watchdog 回滚后的迟到下载错误）；路由 download 失败。
   - `p.state==='downloaded'` → **不受 downloadActive 守卫**（这是 install 失败载荷，此时下载早已 settle）；路由 install 失败。重复迟到 install 错误幂等（回滚到同一态）。
   - 其他 state → 防御兜底 error 态。
2. **p.error 为空（事实载荷）**：
   - state 为 checking/available/not-available → 要求 `activeCheckGen!==null`，否则丢弃（超时后迟到的检查结果）。
   - state 为 downloading（进度）→ 要求 `downloadActive===true`，否则丢弃；重置停滞定时器。
   - state 为 downloaded（settle）→ 要求 `downloadActive===true`，否则丢弃；settle 后 `downloadActive=false` + 清停滞定时器。
3. 字段合并（currentVersion/latestVersion/releaseNotes/progress/bytes/portable 渐进生效）。

**例外**：`refresh()` 与 action 返回值的 apply 是显式调用，bypass 守卫（重派生语义）；但 check() 失败返回值先按 manual 路由（§4.1 第 6 步），不直接 apply。

**explicit 重臂**：explicit apply 收到 `downloading` 事实时置 `downloadActive=true`——渲染层重绑后 refresh 拿到主进程「下载进行中」原始态，watchdog 管辖随之恢复。

## 4. Proposed Change

### 4.1 共享 store（P1-3，状态机所有者）

新建 `packages/desktop-ui/src/stores/app-update.ts`，id `'app-update'`。形态（schema，非实现）：

```ts
interface AppUpdateState {
  state: 'idle'|'checking'|'available'|'not-available'|'downloading'|'downloaded'|'error'
  currentVersion: string; latestVersion: string; releaseNotes: string
  progress: number                 // 0-100，兼容保留
  downloadedBytes: number          // 新增
  totalBytes: number | null        // 新增，null=未知
  error: string
  failureStage: 'download' | 'install' | null   // store 本地态，不进 payload
  checking: boolean; portable: boolean
}
// getters
pending: ['available','downloading','downloaded'].includes(state)
busy:    state === 'checking' || state === 'downloading'
// actions
bind()      // capability 门控 → once 守卫 → onEvent(apply) + refresh()；App.vue 独占调用
unbind()    // off() + 清定时器 + bound 复位
apply(p)    // 字段合并 + §3.1 推断 + §3.2 守卫 + watchdog reset
refresh()   // capability 门控 → apply(await status())，bypass 守卫
check(opts?: { manual?: boolean })  // 默认 manual=true；见下
download()  // 守卫 state==='available'；downloadActive=true + 复位 stalledByWatchdog + arm 停滞定时器
            // → bridge.download() → apply 返回值
cancel()    // 清定时器 → bridge.cancel() → apply 返回值；failureStage=null、error=''
install()   // 守卫 state==='downloaded'；installing=true → bridge.install()（void）；
            // 成功即应用退出；同步失败经 error 事件按 §3.1 路由
```

`check()` 语义：

1. capability 门控 + `checking` 守卫（store 级单一真相）。
2. `state==='downloaded'` → 直接 return（短路，不打网络；UI 按钮同步 disabled）。
3. `manual = opts?.manual !== false`；记录 `checkManual`；`gen = ++checkGen`；`activeCheckGen = gen`；置 checking/error=''/failureStage=null。
4. `Promise.race([bridge.check(), 15s 超时 reject])`。
5. settle 时 `gen !== checkGen` → 丢弃（已被更新的 check 取代）。
6. **成功（ok:true）→ apply 返回 payload；失败（ok:false，含 portable/dev 守卫拒绝）与超时/异常 → 先按 manual 路由**：manual ? (state='error', error=友好文案) : (state='idle', error='', console.warn)。**失败返回值不直接 apply**——否则守卫拒绝的 `state:'error'` 载荷会经 §3.1 兜底行让 auto 检查也显示错误，违反 AC3。超时常量 `CHECK_TIMEOUT_MS = 15_000`，文案「检查更新超时（15 秒），请检查网络后重试」。
7. finally：仅当 `activeCheckGen === gen` 时置 null；checking=false。

**删除** `composables/useAppUpdater.ts`；其测试全部用例迁移改写为 `stores/app-update.test.ts`（createPinia + fake-platform，对齐 `stores/global-shortcuts.test.ts` 既有形态）。

### 4.2 Electron 主进程薄化（P0-1/2/3 + P1-2 的壳侧）

`apps/desktop/electron/update-service.js` 逐条改动：

1. `lastStatus` 增 `downloadedBytes: 0, totalBytes: null`；**不增 failureStage**（store 本地态）。
2. `download-progress` handler：转发 `downloadedBytes = p.transferred`、`totalBytes = p.total || null`；percent 保留。
3. **error 语义改原始事实 + check 失败不广播**：
   - `autoUpdater.on('error')`：按 `lastStatus.state` 路由——`downloading`/`downloaded` → `lastStatus.error = msg`（state 保持原始态）+ send `update:error`；`checking` → **抑制广播**（check 失败由返回值承载，防 auto 失败后重载再派生出错误）。
   - `checkForUpdates` catch：`lastStatus = { ...base, state: 'idle', error: msg }`，**不 send**，返回 `{ ok:false, ...lastStatus }`。portable/dev 守卫分支保持现状（state='error' + 返回，不广播）。
   - `startDownloadUpdate` promise.catch：`lastStatus.error = msg`（state 保持 downloading）+ send `update:error`；'cancelled' 忽略逻辑不变。
   - 删除所有操作失败路径的 `state='error'` 改写。
4. `installUpdate`：删 `app.isQuitting = true` 死代码（:180）；保留 `setImmediate(() => autoUpdater.quitAndInstall(true, true))` 与 state 守卫。安装失败恢复依赖 BaseUpdater 内置同步守卫（Current State #5），**不自建 fs 预检**。
5. `checkForUpdates`：保留 portable/dev 守卫、friendlyUpdateError（atom404 文案）、`state==='checking'` 守卫；catch 按第 3 条改原始语义。**不加 downloaded 短路**（store  owns）。
6. `cancelDownloadUpdate`：不变（cancellationToken.cancel + state available + progress 0）。
7. `initAutoUpdater`：autoDownload=false / autoInstallOnAppQuit=false / disableDifferentialDownload=true / ZPLAYER_UPDATE_FEED 覆盖机制全部不变。

### 4.3 契约变更（最小面，全部向后兼容）

`packages/desktop-ui/src/platform/types.ts`：

```ts
export interface UpdatePayload {
  // 现有 7 字段不动：state/currentVersion/latestVersion/releaseNotes/progress/error/portable
  downloadedBytes?: number
  totalBytes?: number | null
}
```

**零改动清单（契约 check() 签名不变，manual 是 store action 参数）**：

- `DesktopUpdaterBridge.check()` 签名不变 → `apps/desktop/src/platform/electron.ts:93-106` 零改动
- `apps/desktop/electron/main.js:1443` handler 零改动
- `apps/desktop/electron/preload.cjs` 零改动（通用 invoke + 白名单已覆盖）
- `apps/desktop-tauri/src/platform/tauri.ts` 零改动（capability=false + 桩；既有测试必须跑绿）
- `install()` 保持 `Promise<void>`，失败经 update:error 事件路由

### 4.4 消费方迁移（4 处）

| 文件 | 改动 |
|---|---|
| `App.vue:108,204-208` | `useAppUpdater()` → `useAppUpdateStore()`；onMounted `store.bind()` / onUnmounted `store.unbind()`；启动自动检查改 `store.check({ manual: false })`（3s 延迟 + autoCheckUpdates 双门控不变） |
| `TopBarUpdate.vue` | store + `pending` getter 替换内联数组；title/label/红点逻辑不变 |
| `Sidebar.vue:19-22` | store + `pending` getter 替换内联数组；其余不变 |
| `AboutSettings.vue` | store + storeToRefs；详见下 |

AboutSettings 具体改动：

- 检查按钮：`:loading="checking"`、disabled 条件不变（downloading/downloaded/!updaterAvailable）。
- available 分支：按钮文案 `failureStage==='download' ? '重试下载' : '下载更新'`；新增错误提示行 `v-if="failureStage==='download'"` 显示 error（danger 样式）。
- downloading 分支：字节文本 `formatBytes(downloadedBytes) + ' / ' + formatBytes(totalBytes)`（totalBytes>0 时）否则「正在下载…」；`totalBytes==null` 时进度条容器加 indeterminate CSS 类：条纹宽 34%，`animation: update-download 1.2s ease-in-out infinite`，`@keyframes update-download { from { transform: translateX(-110%); } to { transform: translateX(310%); } }`；取消按钮不变。
- downloaded 分支：按钮文案 `failureStage==='install' ? '重试安装' : '立即重启安装'`；错误提示行 `v-if="failureStage==='install'"` **包在 downloaded 分支内部**（独立 v-if 会切断模板 v-else-if 链，编译报错）。
- error 分支（manual check 失败）：不变（错误文本 + 检查按钮可再点）。
- 版本号：`v{{ currentVersion || '未知版本' }}`，**删除硬编码 '1.1.1'**（Tauri 壳假版本修复）。

新增 `packages/desktop-ui/src/utils/format-bytes.ts`：对齐 `TorrentFileSelectModal.vue:47-51` 既有内联形态（0 B / KB 取整 / MB、GB 一位小数，1024 进制）。**不动既有 4 处内联实现**（防范围蔓延）。

### 4.5 下载停滞 watchdog（P1-4，store 侧）

- 常量 `DOWNLOAD_STALL_TIMEOUT_MS = 30_000`。
- `download()` arm 定时器；每个 progress payload（onEvent 或返回值）重置；downloaded settle / 失败回滚 / cancel 清除。
- 触发：置 `stalledByWatchdog` → `downloadActive=false` → `bridge.cancel()`（best-effort）→ 自行 apply 回滚：state=available、failureStage=download、error=「下载停滞超过 30 秒，已自动取消，请检查网络后重试」。
- **用户手动取消 vs watchdog 取消**：cancel() 路径 failureStage=null、error=''；watchdog 路径带 failureStage + 停滞文案。store 自己发起的 cancel 自己知道，无需壳侧标志。
- **诚实边界**：低速爬行（字节还在动）持续重置定时器，watchdog 不触发。爬行靠 §4.6 换通道根治；watchdog 只兜「完全停滞」。
- Tauri 未来注意：plugin-updater 无取消 API（MangoDisk 也没有），adapter cancel() no-op 即可，store 回滚照常工作。

### 4.6 自建 feed（P1-5，CF R2 + 自定义域名）

**客户端**：

- `apps/desktop/package.json:126-130` publish 改：

```json
"publish": { "provider": "generic", "url": "https://updates.<你的域名>/electron/" }
```

- electron-builder 生成的 `app-update.yml` 随之指向 R2，**不再走 GitHub API/atom**。`/electron/` 命名空间给未来 Tauri manifest 留位（§4.7）。
- latest*.yml 的 files[].url 是相对文件名（Current State #16 实样验证），generic provider 按 feed base 解析 → 资产放 bucket `electron/` 前缀下即可，**无需改写 yml**。sha512 完整性校验照常。
- `ZPLAYER_UPDATE_FEED` dev 覆盖机制不动；dev-app-update.yml 可指向 R2 或本地目录测试。
- **单 feed 无 fallback**：R2 不可达 → 检查失败（manual 报错 / auto 静默）；GitHub Release 页保留人工下载兜底。

**CI（`.github/workflows/release.yml`）**：

- win/mac 矩阵 job 的 `gh release upload` 步骤（:308-336）之后各加 R2 镜像步骤，骨架：

```yaml
- name: Mirror assets to R2 (Windows)
  if: matrix.target == 'win' && startsWith(github.ref, 'refs/tags/v')
  env:
    CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
    CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
  run: |
    npx wrangler@4 r2 object put zplayer-updates/electron/latest.yml --file=apps/desktop/release/latest.yml
    for f in apps/desktop/release/*.exe apps/desktop/release/*.exe.blockmap; do
      npx wrangler@4 r2 object put "zplayer-updates/electron/$(basename "$f")" --file="$f"
    done
```

  mac 同理（latest-mac.yml + *.dmg + *.dmg.blockmap）。
- **gh release upload 必须保留，不是可选**：老客户端打包内 app-update.yml 仍指向 GitHub，它们**最后一次升级**必须能从 GitHub Release 拿到新版（装上新版后才切到 R2）。砍掉 GitHub 上传 = 老客户端更新通道断掉。
- 时序：镜像先于 publish-release（draft=false），feed 生效略早于 Release 页公开，无害。
- 新增 secrets：`CLOUDFLARE_API_TOKEN`（R2 edit 权限）+ `CLOUDFLARE_ACCOUNT_ID`。

**缓存策略（CF Cache Rules，dashboard 一次性配置）**：

| 匹配 | Cache-Control | 理由 |
|---|---|---|
| URI path ends with `.yml` | `no-cache` | 更新元数据必须即时生效 |
| 其余（.exe/.dmg/.blockmap） | `public, max-age=31536000, immutable` | 文件名含版本，天然免疫 |

**基建 checklist（用户手动执行）**：

1. 域名接入 Cloudflare（**workers.dev 默认域名国内被墙，不可用**，必须自定义域名）。
2. 创建 R2 bucket `zplayer-updates`。
3. R2 → Settings → Custom Domains 绑定 `updates.<域名>`。
4. 按上表配 CF Cache Rules。
5. CI 仓库 secrets 加 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`。
6. publish config 填入真实域名。
7. 验证：`curl -I https://updates.<域名>/electron/latest.yml` 可达 + Cache-Control 正确。

### 4.7 Tauri 接线预留（本轮零代码，未来批次照表施工）

| plugin-updater / Tauri API | 映射到契约 | 先例 |
|---|---|---|
| `check({ headers, timeout })` | `check()` → UpdatePayload | MangoDisk `app-update-service.ts:82-100` |
| DownloadEvent Started（contentLength）/ Progress（chunkLength 累加）/ Finished | downloadedBytes/totalBytes | MangoDisk reportProgress `:39-50` |
| `update.install()` throw | error payload（state=downloaded）→ store §3.1 推断 install 失败 | store 语义复用 |
| relaunch（plugin-process） | 并入 `install()` 内部（契约 install(): Promise<void> 不变） | — |
| cancel | best-effort no-op（plugin-updater 无取消 API），store 回滚照常 | §4.5 |
| `capabilities.updater` 翻 true + tauri.conf.json `plugins.updater.endpoints` | 指向同一 R2 域名 | 见下 |

**格式差异（关键）**：Tauri updater 吃自己的 `latest.json`（platforms + minisign signature），**不是** electron 的 latest.yml。bucket 布局已留 `/tauri/` 前缀；未来发布流水线需额外生成 Tauri manifest + minisign 签名（tauri signer key），与 electron 资产并存。

**错误文案约定**：Tauri adapter 已有超时映射启发式（`tauri.ts:40`，'Request timeout' 前缀，与 Electron 主进程同约定）；未来 updater 映射沿用，store 失败路由对文案无假设。

## 5. Acceptance Criteria（pass/fail，附测试卡）

每条测试卡格式：`protects=<守护的可观测行为>; fails_when=<拒绝的错误结果>; no_claim=<绿了不证明什么>`。

1. **下载失败回滚**：state=available + failureStage=download；顶栏+侧栏入口可见；关于页按钮「重试下载」+ 错误文本。
   `protects=失败后更新入口与重试可达; fails_when=state 落 error 或入口消失; no_claim=不证明真实网络失败形态，fake-platform 模拟 error payload`
2. **install 同步失败回滚**：state=downloaded + failureStage=install；按钮「重试安装」；应用不退出；重试可再次触发 install。
   `protects=安装失败可重试且会话不丢; fails_when=state 落 error 或 install 被再调用守卫吞掉; no_claim=不覆盖 UAC 取消（应用已退出，见 Known Limitations）`
3. **auto check 失败静默**：state=idle、error=''，任何 UI 无错误痕迹，仅 console.warn。
   `protects=自动检查不打扰用户; fails_when=auto 失败出现 error 态或错误文本; no_claim=不证明日志落盘，仅 console.warn 调用`
4. **manual check 失败可见**：state=error + 友好文案；检查按钮可再点。
   `protects=手动检查失败有反馈可重试; fails_when=manual 失败被静默; no_claim=同上`
5. **check 15s 超时**：manual → error「检查更新超时（15 秒）…」；auto → idle。
   `protects=检查不无限挂起; fails_when=15s 后仍 checking; no_claim=fake timers 驱动，不证明真实网络挂起形态`
6. **迟到事件守卫**：check 超时 settle 后收到的 available/error 事件不改状态；download 回滚后收到的 progress/下载错误事件不改状态；**install 失败 error 载荷（state=downloaded）不被 downloadActive 守卫丢弃**（§3.2 路由优先级 1）。
   `protects=超时/回滚结果不被旧事件污染且安装失败可达; fails_when=迟到 payload 翻转 state 或 install 错误被吞; no_claim=守卫仅覆盖 onEvent 路径，refresh 显式 bypass 是设计`
7. **downloaded 短路**：state=downloaded 时 store.check() 直接返回，bridge.check 零调用。
   `protects=已下载待装时不打网络不冲状态; fails_when=bridge.check 被调用; no_claim=无`
8. **字节进度**：主进程转发 transferred/total；UI 显示「x MB / y MB」；total 未知 → indeterminate 动画。
   `protects=下载进度可见可判断停滞; fails_when=只有 percent 或 total=null 时显示 0/0; no_claim=组件测试断言文本，不证明真实下载速率`
9. **watchdog 触发**：30s 无 progress → 自动 cancel + available + failureStage=download + 停滞文案。
   `protects=完全停滞不再永远挂着; fails_when=30s 后仍 downloading; no_claim=fake timers + fake 桥，不证明真实 socket 停滞`
10. **watchdog 重置与取消区分**：progress 事件重置定时器（29s 来进度不触发）；用户 cancel → failureStage=null，watchdog cancel → failureStage=download。
    `protects=慢速但正常的下载不被误杀; fails_when=有进度仍触发或两种取消不可区分; no_claim=低速爬行不触发是设计边界不是 bug`
11. **单一 store 实例**：4 消费方共享同一实例；bind 后 onEvent 全程只注册一次。
    `protects=全局状态一致; fails_when=多实例或重复订阅; no_claim=无`
12. **capability 门控先于桥调用**：updater=false → bind/check/download/cancel/install/refresh 全 no-op，Tauri 桩抛错不触发。
    `protects=Tauri 壳启动期无未捕获异常; fails_when=任一 action 触达 unsupported 桩; no_claim=无`
13. **error 推断矩阵**：3 种原始态 × manual/auto 全组合按 §3.1 派生。
    `protects=失败阶段判断唯一真相; fails_when=任一组合派生错误; no_claim=矩阵由 fake payload 驱动，不证明主进程真实 payload 形态（主进程测试互补）`
14. **原始事实/派生 UX 态不变式**：下载/安装失败后 refresh()（模拟重绑）重新派生出与失败时一致的 UX 态；check 失败后 refresh 派生 idle（错误文案不跨重载保留，设计如此）。
    `protects=渲染层重载后状态一致; fails_when=refresh 后下载/安装失败态漂移或 check 失败重载后重现错误; no_claim=check 失败文案不持久是设计边界`
15. **契约零回归**：check 签名不变；preload/main handler/electron.ts/Tauri stub 零改动；`pnpm --filter zplayer-desktop-tauri test` 绿。
    `protects=双壳契约稳定; fails_when=Tauri 既有测试红或桥签名变化; no_claim=无`
16. **既有行为零回归**：portable/dev 守卫、atom404 文案、cancel、3s 延迟+开关、autoDownload=false、tray close 逻辑全部不变。
    `protects=不修坏没坏的东西; fails_when=任一守卫/文案/时序变化; no_claim=tray close 靠既有测试+人工，无新增自动化`
17. **死代码删除**：`app.isQuitting` 行移除，全仓 grep 零命中。
    `protects=无误导性死代码; fails_when=残留; no_claim=无`
18. **publish → generic**：打包产物 app-update.yml 指向 `https://updates.<域名>/electron/`。
    `protects=客户端走 R2 通道; fails_when=yml 仍 github provider; no_claim=构建产物检查，不证明 R2 可达（AC19 互补）`
19. **CI 镜像**：tag 发布后 `curl https://updates.<域名>/electron/latest.yml` 可达；sha512 与 GitHub Release 资产一致；Cache-Control 按规则表。
    `protects=feed 真实可用; fails_when=404/sha512 不一致/yml 被长缓存; no_claim=人工/curl 验证，非自动化测试`
20. **老客户端迁移链**：GitHub Release 保留全部资产上传；旧 GitHub-feed 客户端检查能看到新版。
    `protects=存量用户更新通道不断; fails_when=CI 砍掉 gh upload; no_claim=老客户端最后一次下载仍可能慢（Known Limitations）`
21. **版本空态**：currentVersion 为空时关于页显示「未知版本」，全仓无硬编码 '1.1.1' 版本兜底。
    `protects=Tauri 壳不显示假版本; fails_when=假版本残留; no_claim=正经 appVersion 桥是 P2`

## 6. Testing Plan

| 层 | 内容 | 数量 | 运行命令 |
|---|---|---|---|
| Unit（store，vitest + createPinia + fake-platform） | `stores/app-update.test.ts`：现有 useAppUpdater.test.ts 全部用例迁移 + AC1-14 状态机矩阵（fake timers 驱动超时/watchdog） | ~18 | `pnpm --filter @zplayer/desktop-ui test` |
| Unit（主进程，vitest node env，vi.mock electron/electron-updater） | `electron/update-service.test.ts` 新建：原始 error payload 形态、字节转发、portable/dev 守卫、atom404 文案、cancel、死代码 | ~6 | `pnpm --filter zplayer-desktop test` |
| Component（happy-dom） | `AboutSettings.test.ts` 新建：重试文案×2、字节文本、indeterminate、版本空态、错误提示行 | ~5 | `pnpm --filter @zplayer/desktop-ui test` |
| 既有回归 | desktop-tauri 测试零改动跑绿；契约边界门禁 | 运行 | `pnpm --filter zplayer-desktop-tauri test && pnpm verify:desktop-platform` |
| 全量 | turbo test + 门禁 | 运行 | `pnpm test` |
| 真机 QA | 见下 checklist | 8 项 | 手动 |

真机 QA checklist：

1. Win：检查 → 下载 → 取消 → 重试 → 安装成功（R2 feed）。
2. Win：下载中拔网/挂代理制造完全停滞 → 30s watchdog 触发 → 重试。
3. Win：UAC 取消 → 记录已知限制行为（应用退出，会话丢）。
4. Mac：检查 → 下载（R2）→ 确认 mac 自动安装不可用是既有状态（ad-hoc+dmg），人工 dmg 安装正常。
5. dev 模式：ZPLAYER_UPDATE_FEED 指向本地目录 → 检查/下载/守卫文案。
6. Tauri 壳：启动无异常、关于页「未知版本」、更新按钮 disabled 文案。
7. 老客户端（旧 GitHub-feed 包）：检查能看到新版（迁移链）。
8. `curl -I` R2 latest.yml：可达 + no-cache；资产 immutable。

## 7. Rules for the implementing agent

1. 验收标准是每条测试的 `protects / fails_when / no_claim` 档案：守护的可观测行为、拒绝的错误结果、绿了不证明什么。绝不是「让测试通过」。
2. 真实代码与真实测试同批落地；占位、断言桩、推迟到后续的测试都不算完成。
3. 任何对测试、校验器、CI 步骤、超时、容差、阈值、快照、抑制注释的修改，必须在总结里单独一行报告并说明理由，先于其他结果。
4. 报告的命令必须写明命令与观察到的结果（退出码、计数、失败行）；没跑过的命令不报告；引用的命令绝不静默 stderr。
5. 你的报告在父级复跑之前只是声明：说清你验证了什么、复用了什么、什么没能检查。

## 8. 依赖图与顺序

```
T1 契约(+2 可选字段) ─┬→ T2 主进程薄化 ────→ T5 主进程测试
                      └→ T3 store 状态机 ─→ T4 消费方迁移 ─→ T6 store/组件测试
T7 feed 客户端(publish config，依赖 T8 域名定型)
T8 基建 checklist(用户手动，可并行) ─→ T9 CI 镜像 ─→ T10 真机 QA(依赖 T2+T4+T9)
```

顺序理由：T1 先行因为字节字段是 T2/T3 共同输入；T2/T3 可并行（原始 payload 语义在 §3.1/§4.2 已写死，双方按契约施工）；**T3+T4+T6 必须同一原子提交**（删 composable 与消费方迁移不可分拆，否则中间态编译红）；T9 依赖 T8 的 bucket/域名/secrets 就绪；T10 最后因为要真实 R2 通道。

## 9. Effort Estimate

| 项 | 工时 |
|---|---|
| T1 契约 | 0.25h |
| T2 主进程薄化 | 1.5h |
| T3 store 状态机 | 3h |
| T4 消费方迁移 + format-bytes | 1.75h |
| T5 主进程测试 | 1h |
| T6 store/组件测试 | 2.5h |
| T7 feed 客户端 | 0.25h |
| T9 CI 镜像 | 1.5h |
| T10 真机 QA | 1.5h |
| **合计** | **~13.25h human / CC ~1.5h**（T8 基建为用户手动时间，不计入） |

## 10. Rollback Plan

单 revert commit 即可。无持久化 schema 变更（payload 新字段全可选、不落盘；failureStage 是 store 内存态）。publish config 回退后下次构建 app-update.yml 自动回 GitHub provider。R2 残留对象无害（无客户端引用后自然失效）。CI 镜像步骤独立，可单独 revert 不影响 GitHub Release 主通道。

## 11. Known Limitations（明确不修，记录在案）

1. **UAC 取消 / 安装器中途失败 → 会话丢失**：spawn 成功后应用即退出（BaseUpdater.js:18-22），本会话不可恢复。根治 = P2 Windows passive 解耦（应用存活时拉起安装器，需真机验证 NSIS hooks；注意 zplayer NSIS 是 assisted 安装器 oneClick=false）。
2. **macOS 自动更新不可用**：ad-hoc 签名 + dmg only（Current State #13）。需 Developer ID + zip target + notarize，独立批次（依赖 Apple 开发者账号）。本轮 feed 镜像 mac 资产仅为一致性/人工下载。
3. **低速爬行 watchdog 不兜**：字节在动就不触发（设计边界）。靠 R2 通道根治；若 R2 也爬行，用户只能手动取消。
4. **R2 单点**：无多 feed fallback；R2 挂 → 检查失败，GitHub Release 页人工兜底。
5. **Tauri 壳版本空态**：本轮只删假版本；正经 shell-agnostic appVersion 桥是 P2。
6. **老客户端最后一次下载仍走 GitHub**：可能慢/爬，装上新版后根治（迁移链代价，AC20）。

## 12. Out of Scope

Tauri updater 实现（§4.7 仅预留映射表）、mac 签名/zip/notarize 批次、Windows passive 安装解耦、多 feed fallback、releaseNotes 消毒 Markdown 渲染（现 pre 纯文本保留）、install-id 遥测、unread 徽标新语义（保留现有红点）、自动下载/静默安装（保持手动触发）、appVersion 契约桥、既有 4 处内联字节格式化重构。

## 13. Do Not Touch

- `autoDownload=false` / `autoInstallOnAppQuit=false` / `disableDifferentialDownload=true` 策略
- portable/dev 守卫、friendlyUpdateError atom404 文案、cancellationToken 取消机制
- 启动 3s 延迟 + `settingStore.autoCheckUpdates` 开关双门控
- preload 白名单（invoke/push 双清单）、main.js tray close / before-quit 逻辑
- `apps/desktop-tauri` 全部既有代码与测试（零改动，跑绿即可）
- release.yml 的 gh release upload / draft / publish 主流程（只加镜像步，不改既有步）
- 既有 4 处内联字节格式化（TorrentFileSelectModal 等）

## 14. Files Reference

| 文件 | 改动 |
|---|---|
| `packages/desktop-ui/src/platform/types.ts:118-126` | UpdatePayload +downloadedBytes?/totalBytes?（唯一契约改动） |
| `packages/desktop-ui/src/stores/app-update.ts` | 新建：状态机所有者（§4.1） |
| `packages/desktop-ui/src/stores/app-update.test.ts` | 新建：~18 例（迁移 + 状态机矩阵） |
| `packages/desktop-ui/src/composables/useAppUpdater.ts` | 删除 |
| `packages/desktop-ui/src/composables/useAppUpdater.test.ts` | 删除（用例迁移至 store 测试） |
| `packages/desktop-ui/src/App.vue:108,204-208` | store bind/unbind + check({manual:false}) |
| `packages/desktop-ui/src/components/TopBarUpdate.vue:10-14` | store + pending getter |
| `packages/desktop-ui/src/components/Sidebar.vue:19-22` | store + pending getter |
| `packages/desktop-ui/src/components/settings/AboutSettings.vue` | store + 重试文案 + 字节 + indeterminate + 版本空态（§4.4） |
| `packages/desktop-ui/src/components/settings/AboutSettings.test.ts` | 新建：~5 例 |
| `packages/desktop-ui/src/utils/format-bytes.ts` | 新建（对齐 TorrentFileSelectModal.vue:47-51） |
| `apps/desktop/electron/update-service.js` | 薄化：原始 error payload / 字节转发 / 死代码删除（§4.2） |
| `apps/desktop/electron/update-service.test.ts` | 新建：~6 例（vitest node env） |
| `apps/desktop/package.json:126-130` | publish → generic `https://updates.<域名>/electron/` |
| `.github/workflows/release.yml:308-336` | win/mac upload 后各加 R2 镜像步（§4.6） |
| `apps/desktop/electron/preload.cjs` | 零改动（验证） |
| `apps/desktop/electron/main.js:1443` | 零改动（验证） |
| `apps/desktop/src/platform/electron.ts:93-106` | 零改动（验证） |
| `apps/desktop-tauri/src/platform/tauri.ts` | 零改动（验证 + 测试跑绿） |

## 15. Related

- MangoDisk 参考文件（github.com/harry0703/MangoDisk）：`src/stores/app-update-store.ts`（状态机/manual 分流/回滚先例）、`src/lib/services/app-update-service.ts`（薄包装/字节进度先例）、`src/layouts/components/md-about-dialog.vue`（indeterminate/重试文案先例）
- CLAUDE.md「APP m3u8 ad-strip pLoader」章节：多副本逻辑漂移教训（本轮状态机单份的依据）
- `docs/PLAYER-ADSTRIP-UNIFY-SPEC.md`：spec 文档形态先例
- 会话对比分析（2026-11-23）：zplayer vs MangoDisk 更新系统逐项对比
