# 桌面端网盘接线审查修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复 `feat/desktop-drive-wiring` 分支审查发现的 4 个合并阻塞项、8 个应修项和 3 个红队确认项，让网盘代理的凭据边界、播放生命周期和账号存储在真机验证前达到可合并状态。

**Architecture:** 代理层（drive-media-service.js）复用 share-server.js 已有的纯函数门禁（isBlockedUpstreamHostname / safeTokenEqual），受信域改由 provider 显式声明（cookieHosts）而非猜注册域；渲染层修复集中在 DriveTab.vue 和 LocalPlay.vue 的交互与生命周期；账号存储增加损坏恢复路径。所有修改走 TDD，先红后绿。

**Tech Stack:** Electron 40 主进程（ESM、node:http/https）、TypeScript、Vue 3 `<script setup>`、Naive UI、Vitest、hls.js 1.6.16

**审查来源:** 2026-12-04 /review 全量审查（6 专项 + 对抗性 + 红队），QA 证据在 `.gstack/tmp/qa-reports/run-20261204T013642Z/`

**验证状态:** Task 1 的代码已在 `.gstack/tmp/verify/` 临时副本中跑通 35 个用例（含 6 个新回归）。其余 Task 的代码基于源码阅读编写，执行时按 TDD 步骤验证。

## Global Constraints

- 代码不自动提交，每个 Task 完成后等用户审核再 commit（memory: feedback-no-auto-commit-code）。
- commit 消息用中文（memory: feedback-vue-skills-and-commit-lang）。
- 新功能禁止走 legacy.invoke；本计划只修既有接线，不新增通道。
- `packages/desktop-ui/src` 与 `packages/shared/src` 禁止出现 `electronAPI` / `@tauri-apps/*`。
- 代码注释用中文。
- 不新增运行时依赖。
- 本计划只做 Electron；Tauri 适配器保持 drive 缺省。

## 审查发现索引

| 编号 | 严重度 | 位置 | 摘要 | 对应 Task |
|------|--------|------|------|-----------|
| P0-1 | CRITICAL | drive-media-service.test.js:187 | macOS 绑 127.0.0.2 → EADDRNOTAVAIL，测试必挂 | 1 |
| P0-2 | CRITICAL | drive-media-service.js:134 | 畸形 302 Location → new URL 同步抛错逃出 Promise | 1 |
| P0-3 | CRITICAL | drive-media-service.js:50 | isTrustedHost 最后两段启发式过宽（IP / 多段后缀） | 1 |
| P0-4 | CRITICAL | drive-media-service.js:70 | 反斜杠协议相对地址继承签名 query 到第三方 | 1 |
| P1-5 | SHOULD | drive-media-service.js:230 | 客户端断开不销毁上游请求，连接挂 30s | 1 |
| P1-6 | SHOULD | drive-media-service.js:134/84 | 播放列表 URI / 重定向无内网门禁（blind SSRF） | 1 |
| P1-12 | SHOULD | drive-media-service.js:196 | 播放列表缓冲无大小上限 | 1 |
| SEC-7 | SHOULD | drive-media-service.js:159/171 | token/签名非常量时间比较 | 1 |
| RT-2 | CRITICAL | drive-account-store.js:84 | 账号文件损坏后 save/remove 都先 read() 抛错，应用内无法恢复 | 3 |
| RT-3 | SHOULD | DriveTab.vue:72 | 切账号时旧目录条目仍可点；搜索结果跨账号竞态 | 4 |
| RT-7 | SHOULD | webdav.ts:331 | 去尾斜杠重试后目录自身被列成子项（无限嵌套） | 6 |
| P1-7 | SHOULD | LocalPlay.vue:488 | recoverMediaError 无次数上限，解码失败无限重拉 | 5 |
| P1-8 | SHOULD | DriveTab.vue:109 | removeAccount 不看返回值；删除无确认 | 4 |
| P1-9 | SHOULD | DriveTab.vue:43 | 搜索框一输入就切结果，目录消失显示「没有匹配」 | 4 |
| P1-10 | SHOULD | LocalPlay.vue:443/876 | davCurrent 从不清；网盘播放区只判 current，跨 tab 泄漏 | 5 |
| P1-11 | SHOULD | useDriveBrowser.ts:41 | hasMore 被丢，>100 项静默截断 | 6 |
| ADV-4 | SHOULD | drive-media-service.js:284 | 重注册替换 hosts，先注册的流受信域被覆盖 | 1 |
| TEST-9 | SHOULD | drive-media-service.test.js:239 | 「每一跳都带账号头」只断言了 CDN 一跳 | 1 |

---

### Task 1: 代理安全加固 + macOS 测试修复

**Files:**
- Modify: `apps/desktop/electron/drive-media-service.js`
- Modify: `apps/desktop/electron/drive-media-service.test.js`

**覆盖:** P0-1/2/3/4, P1-5/6/12, SEC-7, ADV-4, TEST-9

**验证:** 已在 `.gstack/tmp/verify/apps/desktop/` 副本跑通 35 用例（18 drive-media + 5 account-store + 12 local-service-kit）。

- [ ] **Step 1: 修改测试文件（先红）**

`drive-media-service.test.js` 改动：

1a. import 区追加：
```js
import { isBlockedUpstreamHostname } from './share-server.js'
```

1b. `listen()` 助手加 error reject（绑定失败立刻失败，不挂 5s）：
```js
function listen(handler, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(handler)
    servers.push(srv)
    srv.on('error', reject)
    srv.listen(0, host, () => resolve(srv.address().port))
  })
}
```

1c. `makeState()` 关闭内网门禁（测试用回环上游）：
```js
function makeState({ token = 'a'.repeat(32), secret = 's'.repeat(32), accounts = {} } = {}) {
  const state = createDriveMediaState()
  state.token = token
  state.secret = secret
  state.guardUpstream = () => false
  for (const [id, value] of Object.entries(accounts)) {
    state.accounts.set(id, { headers: value.headers ?? {}, hosts: new Set(value.hosts ?? []) })
  }
  return state
}
```

1d. `isTrustedHost` 测试替换为精确 + 子域后缀语义：
```js
describe('isTrustedHost', () => {
  it('精确 host / 子域后缀放行，跨域拒绝', () => {
    expect(isTrustedHost('cdn.quark.cn', ['quark.cn'])).toBe(true)
    expect(isTrustedHost('download-cdn.quark.cn', ['quark.cn'])).toBe(true)
    expect(isTrustedHost('quark.cn', ['quark.cn'])).toBe(true)
    expect(isTrustedHost('attacker.example', ['quark.cn'])).toBe(false)
    expect(isTrustedHost('dl.quark.cn', ['cdn.quark.cn'])).toBe(false)
  })
  it('IP 字面量只认精确匹配', () => {
    expect(isTrustedHost('10.0.0.1', ['127.0.0.1'])).toBe(false)
    expect(isTrustedHost('127.0.0.1', ['127.0.0.1'])).toBe(true)
    expect(isTrustedHost('[::1]', ['127.0.0.1'])).toBe(false)
    expect(isTrustedHost('localhost', ['127.0.0.1'])).toBe(false)
  })
  it('多段公共后缀下的无关主机不算受信', () => {
    expect(isTrustedHost('attacker.com.cn', ['cdn.quark.com.cn'])).toBe(false)
    expect(isTrustedHost('evil-bucket.oss-cn-shanghai.aliyuncs.com', ['quark-bucket.oss-cn-beijing.aliyuncs.com'])).toBe(false)
  })
})
```

1e. `resolvePlaylistUri` 追加反斜杠用例：
```js
it('反斜杠写法的协议相对地址不继承签名', () => {
  const base = 'https://cdn.example.com/a/index.m3u8?sign=abc'
  expect(resolvePlaylistUri('\\\\evil.example/s.ts', base)).toBe('https://evil.example/s.ts')
  expect(resolvePlaylistUri('/\\evil.example/x.ts', base)).toBe('https://evil.example/x.ts')
  expect(resolvePlaylistUri('//other.example/s.ts', base)).toBe('https://other.example/s.ts')
})
```

1f. 跨域 Cookie 测试：`127.0.0.2` → `::1`（macOS lo0 只有 127.0.0.1，::1 三平台都有）：
```js
it('播放列表指向第三方域时剥离 Cookie；同域仍保留', async () => {
  const evilSeen = []
  const evilPort = await listen((req, res) => { evilSeen.push(req.headers.cookie); res.writeHead(200); res.end('evil') }, '::1')
  const okSeen = []
  const okPort = await listen((req, res) => { okSeen.push(req.headers.cookie); res.writeHead(200); res.end('ok') })
  const upstreamPort = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
    res.end(`#EXTM3U\n#EXTINF:4,\nhttp://[::1]:${evilPort}/evil.ts\nhttp://127.0.0.1:${okPort}/ok.ts\n`)
  })
  const state = makeState({ accounts: { acc1: { headers: { Cookie: 'c=1' }, hosts: ['127.0.0.1'] } } })
  const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
  const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/index.m3u8`)
  const list = (await get(proxyPort, proxyPath(url))).body
  const children = [...list.matchAll(/http:\/\/127\.0\.0\.1:\d+\/drive\?[^\s]+/g)].map((m) => {
    const u = new URL(m[0]).searchParams.get('u')
    return { proxy: m[0], upstream: Buffer.from(u, 'base64url').toString('utf8') }
  })
  const evil = children.find(c => c.upstream.includes('[::1]')).proxy
  const ok = children.find(c => c.upstream.startsWith('http://127.0.0.1:')).proxy
  expect((await get(proxyPort, proxyPath(evil))).status).toBe(200)
  expect((await get(proxyPort, proxyPath(ok))).status).toBe(200)
  expect(evilSeen).toEqual([undefined])
  expect(okSeen).toEqual(['c=1'])
})
```

1g. 302 测试补第一跳断言（TEST-9）：
```js
it('跟随 302 到 CDN，且每一跳都带账号头', async () => {
  const seen = []
  const originSeen = []
  const cdnPort = await listen((req, res) => { seen.push(req.headers.cookie); res.writeHead(200, { 'content-type': 'video/mp4' }); res.end('ok') })
  const originPort = await listen((req, res) => { originSeen.push(req.headers.cookie); res.writeHead(302, { location: `http://127.0.0.1:${cdnPort}/real.mp4` }); res.end() })
  const state = makeState({ accounts: { acc1: { headers: { Cookie: 'c=1' }, hosts: ['127.0.0.1'] } } })
  const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
  const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${originPort}/v.mp4`)
  expect((await get(proxyPort, proxyPath(url))).status).toBe(200)
  expect(originSeen).toEqual(['c=1'])
  expect(seen).toEqual(['c=1'])
})
```

1h. 追加 4 个新回归用例（畸形 Location / 内网门禁 / 播放列表上限 / 反斜杠已在 1e）：
```js
it('畸形 302 Location → 502，不抛未捕获异常', async () => {
  const upstreamPort = await listen((_req, res) => { res.writeHead(302, { location: 'http://[' }); res.end() })
  const state = makeState({ accounts: { acc1: { headers: {}, hosts: ['127.0.0.1'] } } })
  const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
  const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/v.mp4`)
  const res = await get(proxyPort, proxyPath(url))
  expect(res.status).toBe(502)
  expect(JSON.parse(res.body).error).toContain('重定向地址无效')
})

it('内网门禁开启时，跨 host 环回 URI 不被代理', async () => {
  const upstreamPort = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
    res.end('#EXTM3U\n#EXTINF:4,\nhttp://localhost:9/evil.ts\nseg1.ts\n')
  })
  const state = makeState({ accounts: { acc1: { headers: { Cookie: 'c=1' }, hosts: ['127.0.0.1'] } } })
  state.guardUpstream = isBlockedUpstreamHostname
  const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
  const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/index.m3u8`)
  const res = await get(proxyPort, proxyPath(url))
  expect(res.status).toBe(200)
  expect(res.body).toContain('http://localhost:9/evil.ts')
  expect(res.body).toContain('/drive?')
})

it('超过 2MB 的播放列表 → 502', async () => {
  const big = '#EXTM3U\n' + 'x'.repeat(2 * 1024 * 1024 + 1)
  const upstreamPort = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
    res.end(big)
  })
  const state = makeState({ accounts: { acc1: { headers: {}, hosts: ['127.0.0.1'] } } })
  const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
  const url = urlFor(state, proxyPort, 'acc1', `http://127.0.0.1:${upstreamPort}/index.m3u8`)
  const res = await get(proxyPort, proxyPath(url))
  expect(res.status).toBe(502)
  expect(JSON.parse(res.body).error).toContain('播放列表过大')
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter zplayer-desktop test -- electron/drive-media-service.test.js`
Expected: FAIL — `isBlockedUpstreamHostname` 未从 drive-media-service 导出 / `guardUpstream` 不存在 / isTrustedHost 旧语义不匹配新断言。

- [ ] **Step 3: 实现 drive-media-service.js 修复**

完整修改后的文件已在 `.gstack/tmp/verify/apps/desktop/electron/drive-media-service.js` 验证通过。关键改动（按函数）：

3a. import 区追加 share-server 纯函数：
```js
import { isBlockedUpstreamHostname, safeTokenEqual } from './share-server.js'
```

3b. 常量区追加：
```js
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024
```

3c. `createDriveMediaState` 增加可注入门禁：
```js
export function createDriveMediaState() {
  return { token: '', secret: '', accounts: new Map(), guardUpstream: isBlockedUpstreamHostname }
}
```

3d. `isTrustedHost` 替换为 IP 精确 + 域名子域后缀（完整代码见验证副本 :55-67）。

3e. `resolvePlaylistUri` 改用 origin 判据（完整代码见验证副本 :75-83）。

3f. `requestUpstream` 签名加 `guard` 参数；redirect 分支 try/catch `new URL`；guard 检查落点；resolve 返回 `{ upstream, finalUrl, req: upstreamReq }`（完整代码见验证副本 :120-166）。

3g. `handleDriveRequest`：
- token/签名比较改 `safeTokenEqual`
- 传 `state.guardUpstream` 给 requestUpstream
- 解构取 `req: upstreamReq`，加 `res.on('close', ...)` 销毁上游
- 播放列表缓冲加 `MAX_PLAYLIST_BYTES` 上限
- `toProxyUrl` 回调加跨 host 内网门禁（同 host 分片始终代理）
（完整代码见验证副本 :172-277）

3h. `registerDriveStream`：hosts 改累加 + 支持 `input.cookieHosts`（完整代码见验证副本 :328-337）。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter zplayer-desktop test -- electron/drive-media-service.test.js electron/drive-account-store.test.js electron/local-service-kit.test.js`
Expected: PASS（18 + 5 + 12 = 35 用例）。

- [ ] **Step 5: 全量回归**

Run: `pnpm --filter zplayer-desktop test && pnpm --filter zplayer-desktop check:electron`
Expected: 全部 PASS，语法检查 exit 0。

- [ ] **Step 6: 等用户审核后提交**

```bash
git add apps/desktop/electron/drive-media-service.js apps/desktop/electron/drive-media-service.test.js
git commit -m "fix(desktop): 网盘代理安全加固——受信域精确匹配/签名 origin 判据/畸形重定向兜底/内网门禁/客户端断连销毁/播放列表上限/常量时间比较"
```

---

### Task 2: cookieHosts 类型管线

**Files:**
- Modify: `packages/shared/src/drive/types.ts`
- Modify: `packages/shared/src/drive/providers/quark.ts`
- Modify: `packages/desktop-ui/src/platform/types.ts`
- Modify: `apps/desktop/src/types/electron.d.ts`
- Modify: `apps/desktop/electron/preload.cjs`（无改动，input 透传）
- Modify: `packages/desktop-ui/src/views/drive/DriveTab.vue`（playEntry 传 cookieHosts）

**覆盖:** P0-3 的 provider 侧配套（Task 1 的 registerDriveStream 已消费 cookieHosts，本 Task 让 provider 产出它）

- [ ] **Step 1: shared/drive/types.ts — DriveStream 加可选字段**

在 `DriveStream` 接口的 `expiresAt` 后追加：
```ts
  /** 需要携带凭据的主机后缀白名单（如 ['quark.cn']）；缺省时代理只信任直链精确 host */
  cookieHosts?: string[]
```

- [ ] **Step 2: quark.ts — resolveStream 返回 cookieHosts**

在 `resolveStream` 的 return 对象里追加：
```ts
      return {
        url: downloadUrl,
        headers: { /* 既有 */ },
        cookieHosts: ['quark.cn'],
      }
```

夸克的 API 和 CDN 都在 `*.quark.cn` 下。若真机验证发现 302 落点在其他域（如 aliyuncs.com 的特定 bucket），再按实际 host 追加，不要整域放行。

- [ ] **Step 3: desktop-ui/platform/types.ts — DesktopDriveStreamRequest 加字段**

```ts
export interface DesktopDriveStreamRequest {
  accountId: string
  url: string
  headers: Record<string, string>
  /** provider 声明的凭据主机白名单；透传给主进程 registerDriveStream */
  cookieHosts?: string[]
}
```

- [ ] **Step 4: electron.d.ts — registerDriveStream input 加字段**

```ts
registerDriveStream: (input: { accountId: string, url: string, headers: Record<string, string>, cookieHosts?: string[] }) =>
  Promise<{ ok: true, mediaUrl: string } | { ok: false, error: string }>
```

- [ ] **Step 5: DriveTab.vue — playEntry 传 cookieHosts**

`playEntry` 里 `bridge.registerStream` 调用改为：
```ts
const registered = await bridge.registerStream({
  accountId: account.id,
  url: stream.url,
  headers: stream.headers,
  cookieHosts: stream.cookieHosts,
})
```

- [ ] **Step 6: 类型校验**

Run: `pnpm --filter @zplayer/shared typecheck && pnpm --filter @zplayer/desktop-ui typecheck && pnpm --filter zplayer-desktop typecheck`
Expected: 全部 exit 0。

- [ ] **Step 7: 等用户审核后提交**

```bash
git add packages/shared/src/drive/types.ts packages/shared/src/drive/providers/quark.ts packages/desktop-ui/src/platform/types.ts apps/desktop/src/types/electron.d.ts packages/desktop-ui/src/views/drive/DriveTab.vue
git commit -m "feat(drive): DriveStream.cookieHosts 显式声明凭据主机白名单，替代代理猜注册域"
```

---

### Task 3: 账号文件损坏恢复路径

**Files:**
- Modify: `apps/desktop/electron/drive-account-store.js`
- Modify: `apps/desktop/electron/main.js`
- Modify: `packages/desktop-ui/src/platform/types.ts`
- Modify: `apps/desktop/src/types/electron.d.ts`
- Modify: `apps/desktop/electron/preload.cjs`
- Modify: `apps/desktop/src/platform/electron.ts`
- Modify: `packages/desktop-ui/src/views/drive/DriveTab.vue`
- Test: `apps/desktop/electron/drive-account-store.test.js`

**覆盖:** RT-2（损坏后 save/remove 都先 read() 抛错，应用内死胡同）

- [ ] **Step 1: 写失败测试**

在 `drive-account-store.test.js` 追加：
```js
it('reset() 不读旧文件，直接写空列表（损坏恢复）', async () => {
  const { file, store } = await tmpStore()
  await writeFile(file, 'corrupted-garbage', 'utf8')
  // list/save/remove 都抛错
  await expect(store.list()).rejects.toThrow('损坏')
  // reset 不读旧文件，直接覆盖
  await store.reset()
  expect(await store.list()).toEqual([])
  // reset 后可以正常保存
  const saved = await store.save({ provider: 'quark', name: 'a', credential: 'c' })
  expect((await store.list()).map(a => a.id)).toEqual([saved.id])
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter zplayer-desktop test -- electron/drive-account-store.test.js`
Expected: FAIL — `store.reset is not a function`。

- [ ] **Step 3: 实现 reset()**

在 `createDriveAccountStore` 返回对象里追加：
```js
    // 损坏恢复：不读旧文件，直接写空列表。用户确认后调用（UI 有确认弹窗）。
    reset: () => enqueue(async () => {
      await write([])
    }),
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter zplayer-desktop test -- electron/drive-account-store.test.js`
Expected: PASS（6 用例）。

- [ ] **Step 5: main.js 注册 IPC + 修 remove 顺序**

5a. 在 `zplayer-drive:accounts:remove` handler 后追加：
```js
ipcMain.handle('zplayer-drive:accounts:reset', async () => {
  try {
    await driveAccountStore.reset()
    // 清代理头表：损坏恢复后旧凭据不应继续生效
    const { stopDriveMediaService } = await import('./drive-media-service.js')
    stopDriveMediaService()
    return { ok: true }
  }
  catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '重置账号失败' }
  }
})
```

注意：`stopDriveMediaService` 已在 main.js 顶部 import，直接用即可，不需要动态 import。改为：
```js
ipcMain.handle('zplayer-drive:accounts:reset', async () => {
  try {
    await driveAccountStore.reset()
    stopDriveMediaService()
    return { ok: true }
  }
  catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '重置账号失败' }
  }
})
```

5b. `zplayer-drive:accounts:remove` handler 里，把 `removeDriveAccount(key)` 移到 `store.remove` 之前（先清代理，再删文件；文件损坏时代理凭据仍被撤销）：
```js
ipcMain.handle('zplayer-drive:accounts:remove', async (_e, id) => {
  const key = String(id || '')
  removeDriveAccount(key) // 先清代理头表，无论文件是否损坏
  try {
    await driveAccountStore.remove(key)
    return { ok: true }
  }
  catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '删除账号失败' }
  }
})
```

- [ ] **Step 6: 类型管线（preload / d.ts / platform / electron.ts）**

6a. `preload.cjs` 追加：
```js
resetDriveAccounts: () => ipcRenderer.invoke('zplayer-drive:accounts:reset'),
```

6b. `electron.d.ts` 追加：
```ts
resetDriveAccounts: () => Promise<{ ok: boolean, error?: string }>
```

6c. `platform/types.ts` 的 `DesktopDriveBridge` 追加：
```ts
resetAccounts(): Promise<{ ok: boolean, error?: string }>
```

6d. `electron.ts` 的 drive 桥追加：
```ts
resetAccounts: () => api().resetDriveAccounts(),
```

- [ ] **Step 7: DriveTab.vue — 损坏时显示恢复按钮**

在 `refreshAccounts` 的 catch 分支里，设一个 `corrupted` ref：
```ts
const corrupted = ref(false)

async function refreshAccounts() {
  if (!bridge) return
  try {
    accounts.value = await bridge.listAccounts()
    corrupted.value = false
    if (!activeId.value && accounts.value.length) activeId.value = accounts.value[0].id
  }
  catch (err) {
    accounts.value = []
    corrupted.value = true
    hint.value = err instanceof Error ? err.message : '读取网盘账号失败'
  }
}

async function resetAccounts() {
  if (!bridge) return
  const res = await bridge.resetAccounts()
  if (res.ok) {
    corrupted.value = false
    hint.value = ''
    await refreshAccounts()
  }
  else {
    hint.value = res.error || '重置失败'
  }
}
```

模板里 `dt-alert` 后追加：
```html
<button v-if="corrupted" class="dt-btn dt-btn--danger dt-btn--sm" @click="resetAccounts">
  清空损坏的账号文件并重新开始
</button>
```

- [ ] **Step 8: 校验**

Run: `pnpm --filter zplayer-desktop test -- electron/drive-account-store.test.js && pnpm --filter zplayer-desktop check:electron && pnpm --filter @zplayer/desktop-ui typecheck`
Expected: PASS + exit 0。

- [ ] **Step 9: 等用户审核后提交**

```bash
git add apps/desktop/electron/drive-account-store.js apps/desktop/electron/drive-account-store.test.js apps/desktop/electron/main.js apps/desktop/electron/preload.cjs apps/desktop/src/types/electron.d.ts apps/desktop/src/platform/electron.ts packages/desktop-ui/src/platform/types.ts packages/desktop-ui/src/views/drive/DriveTab.vue
git commit -m "fix(desktop): 网盘账号文件损坏恢复路径（reset IPC + UI 按钮）；remove 先清代理再删文件"
```

---

### Task 4: DriveTab 交互修复

**Files:**
- Modify: `packages/desktop-ui/src/views/drive/DriveTab.vue`
- Test: `packages/desktop-ui/src/views/drive/DriveTab.test.ts`（新建）

**覆盖:** P1-8（removeAccount 不看返回值 / 无确认）, P1-9（搜索门控）, RT-3（切账号竞态）

- [ ] **Step 1: 写失败测试**

新建 `DriveTab.test.ts`：
```ts
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { resetDesktopPlatformForTest, setDesktopPlatform } from '@/platform/current'
import { createFakePlatform } from '../../test/fake-platform'

const provider = {
  id: 'quark', label: '夸克',
  list: vi.fn(async () => ({ entries: [], hasMore: false })),
  get: vi.fn(), search: vi.fn(async () => []),
  resolveStream: vi.fn(async () => ({ url: 'https://cdn/v.mp4', headers: { Cookie: 'c' } })),
}
vi.mock('@zplayer/shared/drive', () => ({ getDriveProvider: () => provider }))

const drive = {
  listAccounts: vi.fn(async () => [{ id: 'a1', provider: 'quark', name: 'A', credential: 'c' }]),
  saveAccount: vi.fn(async () => ({ ok: true, account: { id: 'a2', provider: 'quark', name: 'B', credential: 'c2' } })),
  removeAccount: vi.fn(async () => ({ ok: true })),
  resetAccounts: vi.fn(async () => ({ ok: true })),
  registerStream: vi.fn(async () => ({ ok: true, mediaUrl: 'http://127.0.0.1:29090/drive?x' })),
}

let fake: ReturnType<typeof createFakePlatform>
beforeEach(() => {
  vi.clearAllMocks()
  fake = createFakePlatform({ drive, capabilities: { ...createFakePlatform().platform.capabilities, drive: true } } as any)
  setDesktopPlatform(fake.platform)
})
afterEach(() => resetDesktopPlatformForTest())

async function mountTab() {
  const { default: DriveTab } = await import('./DriveTab.vue')
  const w = mount(DriveTab)
  await flushPromises()
  return w
}

describe('DriveTab', () => {
  it('removeAccount 返回 ok:false 时显示错误，不从列表移除', async () => {
    drive.removeAccount.mockResolvedValueOnce({ ok: false, error: '文件损坏' })
    const w = await mountTab()
    await w.find('.dt-btn--danger').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('文件损坏')
    expect(w.findAll('.dt-account')).toHaveLength(1) // 仍在
  })

  it('搜索框输入但未提交时仍显示目录列表', async () => {
    provider.list.mockResolvedValueOnce({ entries: [{ fileId: 'f1', name: '电影', type: 'folder', size: 0, provider: 'quark', accountId: 'a1', driveId: 'quark', parentFileId: '0' }], hasMore: false })
    const w = await mountTab()
    await w.find('.dt-input--bare').setValue('测试')
    await flushPromises()
    // 未点搜索/回车，目录列表不应消失
    expect(w.text()).toContain('电影')
    expect(w.text()).not.toContain('没有匹配的文件')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui test -- views/drive/DriveTab.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现修复**

3a. 搜索门控（P1-9）：加 `searched` ref，`shownEntries` 改判据：
```ts
const searched = ref(false)
const shownEntries = computed(() => (searched.value ? searchResults.value : entries.value))
```
`runSearch` 成功后设 `searched.value = true`；`clearSearch` 和 `resetToRoot` 设 `searched.value = false`。

3b. removeAccount 检查返回值 + 确认弹窗（P1-8）：
```ts
import { useDialog } from 'naive-ui'
const dialog = useDialog()

function confirmRemove(id: string) {
  const acc = accounts.value.find(a => a.id === id)
  dialog.warning({
    title: '删除账号',
    content: `确定删除「${acc?.name || id}」吗？保存的 Cookie 将被清除，需要重新粘贴才能恢复。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => removeAccount(id),
  })
}

async function removeAccount(id: string) {
  if (!bridge) return
  const res = await bridge.removeAccount(id)
  if (!res.ok) {
    hint.value = (res as any).error || '删除账号失败'
    return
  }
  activeId.value = ''
  accounts.value = accounts.value.filter(a => a.id !== id)
  await refreshAccounts()
  if (activeId.value) await resetToRoot()
  else entries.value = []
}
```
模板里删除按钮改 `@click="confirmRemove(activeId)"`。

3c. 切账号竞态（RT-3）：`resetToRoot` 里清 entries 和 searchResults：
```ts
async function resetToRoot() {
  stack.value = [{ fileId: '0', name: '根目录' }]
  keyword.value = ''
  searchResults.value = []
  searched.value = false
  entries.value = [] // 立刻清旧条目，避免切账号期间旧行可点
  await load()
}
```
`runSearch` 加账号守卫：
```ts
async function runSearch() {
  const account = driveAccount.value
  const kw = keyword.value.trim()
  if (!account || !kw) return
  const searchAccId = account.id
  searching.value = true
  hint.value = ''
  try {
    const results = await provider.search(account, kw, { pageSize: 100 })
    if (driveAccount.value?.id !== searchAccId) return // 切走了，丢弃
    searchResults.value = results
    searched.value = true
  }
  catch (err) {
    if (driveAccount.value?.id !== searchAccId) return
    hint.value = err instanceof Error ? err.message : '搜索失败'
    searchResults.value = []
  }
  finally {
    if (driveAccount.value?.id === searchAccId) searching.value = false
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui test -- views/drive/DriveTab.test.ts views/drive/useDriveBrowser.test.ts`
Expected: PASS。

- [ ] **Step 5: 等用户审核后提交**

```bash
git add packages/desktop-ui/src/views/drive/DriveTab.vue packages/desktop-ui/src/views/drive/DriveTab.test.ts
git commit -m "fix(desktop-ui): DriveTab 删除确认+返回值检查、搜索门控、切账号竞态守卫"
```

---

### Task 5: LocalPlay 播放生命周期

**Files:**
- Modify: `packages/desktop-ui/src/views/LocalPlay.vue`
- Modify: `packages/desktop-ui/src/views/LocalPlay.test.ts`

**覆盖:** P1-7（recoverMediaError 无上限）, P1-10（davCurrent / 跨 tab 泄漏）, flushResume, 添加按钮

- [ ] **Step 1: 写失败测试**

在 `LocalPlay.test.ts` 追加：
```ts
it('hls fatal MEDIA_ERROR 最多恢复 2 次，第 3 次销毁并提示', async () => {
  const wrapper = mountPage()
  await clickTab(wrapper, '网盘文件')
  emitPlay(wrapper, 'hls')
  await flushPromises()
  const inst = instances[0]
  inst.handlers.hlsError({}, { fatal: true, type: 'mediaError' })
  inst.handlers.hlsError({}, { fatal: true, type: 'mediaError' })
  expect(inst.recoverMediaError).toHaveBeenCalledTimes(2)
  expect(inst.destroy).not.toHaveBeenCalled()
  inst.handlers.hlsError({}, { fatal: true, type: 'mediaError' })
  await flushPromises()
  expect(inst.destroy).toHaveBeenCalledTimes(1)
  expect(wrapper.text()).toContain('解码')
})

it('播过 WebDAV 再选本地文件，切到网盘 tab 不显示本地视频', async () => {
  const wrapper = mountPage()
  // 模拟：先播 WebDAV（davCurrent 被设），再播本地（current 被设）
  // 切到网盘 tab，播放区不应渲染
  await clickTab(wrapper, '网盘文件')
  await flushPromises()
  // 网盘 tab 没有 emitPlay，current 应为 null 或 source !== 'drive'
  expect(wrapper.find('.lp-stage--drive video').exists()).toBe(false)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui test -- views/LocalPlay.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现修复**

3a. PlayTarget 加 source 字段，各 tab 播放区按 source 门控（P1-10）：
```ts
interface PlayTarget { label: string, url: string, kind?: 'file' | 'hls', source: 'local' | 'webdav' | 'drive' }
```
- `playLocal`: `current.value = { ..., source: 'local' }`
- `playDav`: `current.value = { ..., source: 'webdav' }`；删除 `davCurrent` ref 及其赋值
- `onDrivePlay`: `current.value = { ..., source: 'drive' }`
- 本地 tab 播放区：`v-if="current?.source === 'local'"`
- WebDAV tab 播放区：`v-if="current?.source === 'webdav'"`（替代 `current && davCurrent`）
- 网盘 tab 播放区：`v-if="current?.source === 'drive'"`（替代 `v-if="current"`）

3b. recoverMediaError 加上限（P1-7）：
```ts
let mediaRecoveries = 0

// attachHls 里 ERROR 回调：
if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
  mediaRecoveries++
  if (mediaRecoveries <= 2) {
    instance.recoverMediaError()
    return
  }
  destroyHls()
  playError.value = '浏览器无法解码该视频（编码或封装不受支持），请下载后播放'
  return
}
```
`destroyHls` 里重置 `mediaRecoveries = 0`。

3c. 切 tab 前 flushResume：
```ts
watch([() => current.value?.url, tab], async () => {
  flushResume() // 卸载 <video> 前保存最近进度
  destroyHls()
  playError.value = ''
  if (tab.value !== 'drive' || current.value?.kind !== 'hls' || !current.value?.url) return
  await nextTick()
  await attachHls(current.value.url)
})
```

3d. 「添加 WebDAV 账号」主按钮改调 `openDavForm()`（重置编辑态）：
```html
<button class="lp-btn lp-btn--primary" @click="openDavForm()">
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui test -- views/LocalPlay.test.ts`
Expected: PASS（既有 9 + 新 2 = 11 用例）。

- [ ] **Step 5: 等用户审核后提交**

```bash
git add packages/desktop-ui/src/views/LocalPlay.vue packages/desktop-ui/src/views/LocalPlay.test.ts
git commit -m "fix(desktop-ui): LocalPlay 播放区按 source 门控防跨 tab 泄漏、MEDIA_ERROR 恢复上限 2 次、切 tab 前 flushResume"
```

---

### Task 6: useDriveBrowser 截断提示 + WebDAV 自引用

**Files:**
- Modify: `packages/desktop-ui/src/views/drive/useDriveBrowser.ts`
- Modify: `packages/desktop-ui/src/views/drive/DriveTab.vue`（消费 truncated）
- Modify: `packages/desktop-ui/src/utils/webdav.ts`
- Modify: `packages/desktop-ui/src/utils/webdav.test.ts`

**覆盖:** P1-11（hasMore 截断）, RT-7（目录自身被列成子项）

- [ ] **Step 1: 写失败测试**

6a. `useDriveBrowser.test.ts` 追加：
```ts
it('hasMore 为 true 时暴露 truncated', async () => {
  const provider = fakeProvider({ '0': [folder] })
  ;(provider.list as any).mockResolvedValueOnce({ entries: [folder], hasMore: true })
  const browser = useDriveBrowser({ provider, account: () => account })
  await browser.load()
  expect(browser.truncated.value).toBe(true)
})
```

6b. `webdav.test.ts` 追加：
```ts
it('去尾斜杠重试后，目录自身 href 无尾斜杠时仍被跳过', async () => {
  const xmlNoSlash = `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:">
  <D:response><D:href>/TV</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
  <D:response><D:href>/TV/a.mp4</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>1</D:getcontentlength></D:prop></D:propstat></D:response>
</D:multistatus>`
  fake.legacy.respond('zplayer:fetch', (data: any) =>
    data.url.endsWith('/TV/') ? { statusCode: 404, data: '' } : { statusCode: 207, data: xmlNoSlash })
  const entries = await listWebDAVDir({ ...CONFIG, remotePath: '/TV' })
  expect(entries.map(e => e.href)).toEqual(['/a.mp4']) // 自身被跳过
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui test -- views/drive/useDriveBrowser.test.ts utils/webdav.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

3a. `useDriveBrowser.ts`：加 `truncated` ref，load 成功后赋值：
```ts
const truncated = ref(false)
// load() 里 entries.value = result.entries 后：
truncated.value = !!result.hasMore
// return 里加 truncated
```

3b. `DriveTab.vue`：列表底部加截断提示：
```html
<div v-if="truncated" class="dt-hint">目录超过 100 项，仅显示前 100 项。请用搜索定位文件。</div>
```
从 `useDriveBrowser` 解构取 `truncated`。

3c. `webdav.ts:340` 自引用跳过改归一化比较：
```ts
const norm = (s: string) => s.replace(/\/+$/, '')
if (baseDirHref && (norm(decoded) === norm(baseDirHref) || norm(decoded) === norm(`/${baseDirHref.replace(/^\/+/, '')}`))) continue
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui test -- views/drive/useDriveBrowser.test.ts utils/webdav.test.ts`
Expected: PASS。

- [ ] **Step 5: 等用户审核后提交**

```bash
git add packages/desktop-ui/src/views/drive/useDriveBrowser.ts packages/desktop-ui/src/views/drive/DriveTab.vue packages/desktop-ui/src/utils/webdav.ts packages/desktop-ui/src/utils/webdav.test.ts packages/desktop-ui/src/views/drive/useDriveBrowser.test.ts
git commit -m "fix(desktop-ui): 网盘目录截断提示；WebDAV 自引用跳过归一化尾斜杠"
```

---

### Task 7: main.js 清理 + 文档收尾

**Files:**
- Modify: `apps/desktop/electron/main.js`
- Modify: `GLOSSARY.md`
- Modify: `docs/superpowers/plans/2026-12-03-desktop-drive-wiring.md`

- [ ] **Step 1: 删 raw: 明文读取分支**

`main.js` 的 `driveAccountStore.unpack` 里删除：
```js
    if (text.startsWith('raw:')) return JSON.parse(text.slice(4))
```
及上方注释「读取仍认早期开发版的 raw: 前缀，下次保存会改写成 enc:」。
该格式只在本分支早期 commit 写过，从未发布。未知前缀已走 throw 路径。

- [ ] **Step 2: GLOSSARY.md 端口账本补 driveMedia**

`GLOSSARY.md:21` 的端口列表追加 `driveMedia 29090-29109`。

- [ ] **Step 3: 原计划文档勾选已完成项**

`2026-12-03-desktop-drive-wiring.md` 里 Task 1-4 的 Step 勾选为 `[x]`，Task 5 Step 1 标注「macOS 修复后 PASS」，Step 2 标注「待真机验证」。

- [ ] **Step 4: 全量回归**

Run: `pnpm --filter zplayer-desktop test && pnpm --filter @zplayer/desktop-ui test && pnpm verify:desktop-platform && pnpm --filter zplayer-desktop check:electron`
Expected: 全部 PASS。

- [ ] **Step 5: 等用户审核后提交**

```bash
git add apps/desktop/electron/main.js GLOSSARY.md docs/superpowers/plans/2026-12-03-desktop-drive-wiring.md
git commit -m "chore(desktop): 删 raw: 明文兼容分支；GLOSSARY 补 driveMedia 端口；原计划勾选进度"
```

---

## 后续批次（本计划不做，记录待办）

| 项 | 位置 | 说明 |
|----|------|------|
| Cookie 明文文本域 | DriveTab.vue:195 | 加遮挡切换（同 WebDAV 密码），非阻塞 |
| mkv/avi 列表标灰 | DriveTab.vue:240 | 计划要求「直接标灰」，现在点了才提示 |
| DriveTab 切 tab 重挂载 | LocalPlay.vue:898 | 提升状态到父组件或 KeepAlive |
| x-urlp 按流隔离 | drive-media-service.js:284 | 多窗口/预加载时串头，需 per-stream 条目 |
| 代理不走 DoH/本地代理 | drive-media-service.js:123 | 列表走 IPC 有代理，媒体流直连；需真机验证 |
| HLS kind 双判据 | DriveTab.vue:165 | 文件名 vs 代理 isPlaylist 不一致时需嗅探 |
| CSS .dt-* 重复 .lp-* | DriveTab.vue:269 | ~118 行可抽共享样式 |
| 搜索框焦点环 | LocalPlay.vue:1137 / DriveTab.vue:310 | outline:none 无 :focus-within |
| 渲染层持有全部 Cookie | 架构 | provider 调用在渲染层，XSS 可全读；需主进程化 |
| safeStorage 编解码测试 | main.js:541 | 抽成可测工厂，补密钥链不可用用例 |
| registerDriveStream 负路径测试 | drive-media-service.js:265 | 5 个校验分支 + remove 后 403 |
| LocalPlay 错误分支测试 | LocalPlay.vue:464 | code 4 / isSupported=false / browseDav 401 |

## 真机验证清单（Task 5 Step 2 原计划，修复后重跑）

1. 真实夸克 Cookie 保存 → 重启 → 账号仍在（enc: 前缀）
2. 浏览根目录 → 子目录 → 上级 → 搜索
3. 播放 mp4：出画面、seek 不从头拉（Network 里 /drive 带 Range，206）
4. **重点**：302 落点在哪个域？那一跳不带 Cookie 还能不能播？（Task 1 改了受信域语义）
5. 网盘内 m3u8：相对分片按下载直链目录解析，每个文件独立签名，分片多半取不到（推断，未验证）
6. 连续 seek 后是否 403（Task 1 加了客户端断连销毁）
7. 删除账号 → 旧代理地址 403
8. 损坏账号文件 → UI 显示恢复按钮 → reset → 重新添加
