# 桌面端网盘文件源接线 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让桌面端能添加夸克账号、浏览/搜索网盘文件，并把带 Cookie 的直链通过主进程本地代理交给 `<video>`/hls.js 播放。

**Architecture:** 账号凭据经 safeStorage 加密落盘在主进程；播放流由新的本地 HTTP 代理（127.0.0.1 随机端口 + 会话 token + HMAC 签名）转发，透传 Range/If-Range，并重写 m3u8 子 URI 使分片继续走代理。渲染层通过新的强类型 `DesktopDriveBridge` 访问，不新增 legacy 通道调用。UI 在 `LocalPlay.vue` 增加第三个 tab「网盘文件」，浏览逻辑抽成可测 composable。

**Tech Stack:** Electron 40 主进程（ESM、`node:http`/`node:https`）、TypeScript、Vue 3 `<script setup>`、Naive UI、Vitest、`@zplayer/shared/drive`（已完成的夸克协议层）、`safeStorage`。

**Spec:** `docs/adr/0007-drive-native-provider.md`（决策）、`docs/research/2026-12-03-alist-driver-matrix.md`（凭据矩阵）

## Global Constraints

- 保持 Apache-2.0：不复制 BoxPlayer / clouddrive-cli / AList 的 GPL 代码，只依据公开协议事实重写。
- 新功能禁止走 `legacy.invoke`（`DesktopInvokeChannel` 只收编 P1 存量）；必须加在 `DesktopPlatform` 的强类型桥上。
- `packages/desktop-ui/src` 与 `packages/shared/src` 禁止出现 `electronAPI` / `@tauri-apps/*`（`pnpm verify:desktop-platform` 强制）。
- 代码注释用中文（memory: `comment-language-chinese`）。
- 本地服务只绑 `127.0.0.1`；token 每次服务拉起随机生成；凭据不进 URL query、不进日志。
- 端口窗口唯一事实源是 `apps/desktop/electron/local-service-kit.js::LOCAL_SERVICE_PORTS`，新窗口不得与现有段重叠。
- 本计划只做 Electron；Tauri 适配器保持 `drive` 缺省（可选字段），不写桩实现。
- 不新增运行时依赖。

## Review Focus

- **CDN 重定向**：夸克下载直链常 302 到另一台 CDN，用户期望点开就播；不跟随重定向会 403/黑屏。→ Task 1 测试覆盖 302 且每跳都带账号头。
- **m3u8 子 URI 的签名继承**：相对分片必须继承播放列表的 `?sign=`，绝对 URL 不得继承（否则把签名泄漏给第三方域）。→ Task 1 测试覆盖两种形态。
- **Range 拖动**：用户拖动进度条时上游应收到 `Range`、客户端收到 206 + `Content-Range`；丢失会导致每次 seek 从头拉。→ Task 1 测试覆盖。
- **凭据边界**：Cookie 不能明文落盘、不能出现在媒体 URL、不能串到另一个账号；用户期望删账号后代理立即失效。→ Task 1（token/签名/按账号表头）+ Task 2（加密落盘）+ Task 3（不走 legacy）。
- **失效直链**：上游返回 401/403/410 时，用户期望看到「请重新登录/重新取链」而不是 hls.js 无限重试黑屏。→ Task 1 透传上游状态码；Task 4 UI 在注册流失败时展示可读错误。

---

### Task 1: 主进程媒体代理 `drive-media-service.js`

**Files:**
- Create: `apps/desktop/electron/drive-media-service.js`
- Create: `apps/desktop/electron/drive-media-service.test.js`
- Modify: `apps/desktop/electron/local-service-kit.js`（`LOCAL_SERVICE_PORTS` 追加 `driveMedia`）
- Modify: `apps/desktop/electron/local-service-kit.test.js`（窗口上界 29089 → 29109）

**Interfaces:**
- Consumes: `LOCAL_SERVICE_PORTS`、`bindFirstFree`、`createPendingEnsure`（`./local-service-kit.js`）
- Produces:
  - `LOCAL_SERVICE_PORTS.driveMedia = { start: 29090, end: 29109 }`
  - `createDriveMediaState(): { token: string, accounts: Map<string, { headers: Record<string, string> }> }`
  - `signProxyUrl(token: string, accountId: string, upstreamUrl: string): string`（HMAC-SHA256 前 16 位 hex）
  - `buildProxyUrl(input: { port: number, token: string, accountId: string, upstreamUrl: string }): string`
  - `resolvePlaylistUri(ref: string, baseUrl: string): string`
  - `rewritePlaylist(text: string, options: { baseUrl: string, toProxyUrl: (absUrl: string) => string }): string`
  - `isPlaylist(url: string, contentType?: string): boolean`
  - `handleDriveRequest(req, res, state): Promise<void>`（纯 handler，不依赖模块单例）
  - `registerDriveStream(input: { accountId: string, url: string, headers: Record<string, string> }): Promise<{ ok: true, mediaUrl: string } | { ok: false, error: string }>`
  - `removeDriveAccount(accountId: string): void`
  - `stopDriveMediaService(): void`

- [x] **Step 1: 写失败测试**

Create `apps/desktop/electron/drive-media-service.test.js`（vitest，同 `ipc-fetch-service.test.js` 风格）：

```js
import { afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import {
  buildProxyUrl, createDriveMediaState, handleDriveRequest,
  resolvePlaylistUri, rewritePlaylist, signProxyUrl,
} from './drive-media-service.js'

const servers = []
afterEach(async () => { await Promise.all(servers.splice(0).map(s => new Promise(r => s.close(r)))) })

function listen(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler)
    servers.push(srv)
    srv.listen(0, '127.0.0.1', () => resolve(srv.address().port))
  })
}

function get(port, path) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }))
    }).on('error', reject)
  })
}

describe('resolvePlaylistUri', () => {
  it('相对路径继承 playlist 的签名 query；绝对 URL 不继承', () => {
    const base = 'https://cdn.example.com/a/index.m3u8?sign=abc'
    expect(resolvePlaylistUri('seg1.ts', base)).toBe('https://cdn.example.com/a/seg1.ts?sign=abc')
    expect(resolvePlaylistUri('https://other.example.com/s.ts', base)).toBe('https://other.example.com/s.ts')
  })
})

describe('rewritePlaylist', () => {
  it('分片行与 URI="..." 属性都映射到代理，其余标签原样保留', () => {
    const text = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXTINF:4.0,',
      'seg1.ts',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="zh",URI="audio.m3u8"',
    ].join('\n')
    const out = rewritePlaylist(text, { baseUrl: 'https://cdn.example.com/a/index.m3u8', toProxyUrl: u => `proxy(${u})` })
    expect(out).toContain('proxy(https://cdn.example.com/a/seg1.ts)')
    expect(out).toContain('URI="proxy(https://cdn.example.com/a/key.bin)"')
    expect(out).toContain('URI="proxy(https://cdn.example.com/a/audio.m3u8)"')
    expect(out).toContain('#EXTINF:4.0,')
  })
})

describe('handleDriveRequest', () => {
  it('注入账号头 + 透传 Range，206 与 Content-Range 原样回传', async () => {
    const seen = []
    const upstreamPort = await listen((req, res) => {
      seen.push(req.headers)
      res.writeHead(206, { 'content-type': 'video/mp4', 'content-range': 'bytes 0-3/100', 'content-length': 4 })
      res.end('abcd')
    })
    const state = createDriveMediaState()
    state.token = 'a'.repeat(32)
    state.accounts.set('acc1', { headers: { Cookie: 'c=1', 'User-Agent': 'UA' } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = buildProxyUrl({ port: proxyPort, token: state.token, accountId: 'acc1', upstreamUrl: `http://127.0.0.1:${upstreamPort}/v.mp4` })

    const res = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: proxyPort, path: new URL(url).pathname + new URL(url).search, headers: { Range: 'bytes=0-3' } }, (r) => {
        const chunks = []
        r.on('data', c => chunks.push(c))
        r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks).toString() }))
      }).on('error', reject)
    })

    expect(res.status).toBe(206)
    expect(res.headers['content-range']).toBe('bytes 0-3/100')
    expect(res.body).toBe('abcd')
    expect(seen[0].cookie).toBe('c=1')
    expect(seen[0].range).toBe('bytes=0-3')
  })

  it('token 错或签名错一律 403，且不请求上游', async () => {
    let hits = 0
    const upstreamPort = await listen((_req, res) => { hits++; res.end('x') })
    const state = createDriveMediaState()
    state.token = 'b'.repeat(32)
    state.accounts.set('acc1', { headers: {} })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const upstream = `http://127.0.0.1:${upstreamPort}/v.mp4`
    const good = buildProxyUrl({ port: proxyPort, token: state.token, accountId: 'acc1', upstreamUrl: upstream })

    expect((await get(proxyPort, good.replace(state.token, 'c'.repeat(32)))).status).toBe(403)
    const tampered = good.replace(encodeURIComponent(Buffer.from(upstream).toString('base64url')), Buffer.from('http://evil/x').toString('base64url'))
    expect((await get(proxyPort, tampered)).status).toBe(403)
    expect(hits).toBe(0)
  })

  it('播放列表被重写为代理地址，分片请求才能继续带 Cookie', async () => {
    const upstreamPort = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\nseg1.ts\n')
    })
    const state = createDriveMediaState()
    state.token = 'd'.repeat(32)
    state.accounts.set('acc1', { headers: { Cookie: 'c=1' } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = buildProxyUrl({ port: proxyPort, token: state.token, accountId: 'acc1', upstreamUrl: `http://127.0.0.1:${upstreamPort}/a/index.m3u8` })
    const u = new URL(url)

    const res = await get(proxyPort, u.pathname + u.search)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('mpegurl')
    expect(res.body).toContain(`127.0.0.1:${proxyPort}/drive?`)
    expect(res.body).not.toContain('\nseg1.ts\n')
  })

  it('上游 403 原样透传（UI 才能提示重新登录/重新取链）', async () => {
    const upstreamPort = await listen((_req, res) => { res.writeHead(403, { 'content-type': 'text/html' }); res.end('expired') })
    const state = createDriveMediaState()
    state.token = 'f'.repeat(32)
    state.accounts.set('acc1', { headers: {} })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = buildProxyUrl({ port: proxyPort, token: state.token, accountId: 'acc1', upstreamUrl: `http://127.0.0.1:${upstreamPort}/v.mp4` })
    const u = new URL(url)
    expect((await get(proxyPort, u.pathname + u.search)).status).toBe(403)
  })

  it('两个账号各自带自己的 Cookie，不串头', async () => {
    const seen = []
    const upstreamPort = await listen((req, res) => { seen.push(req.headers.cookie); res.writeHead(200); res.end('x') })
    const state = createDriveMediaState()
    state.token = '1'.repeat(32)
    state.accounts.set('acc1', { headers: { Cookie: 'c=1' } })
    state.accounts.set('acc2', { headers: { Cookie: 'c=2' } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    for (const acc of ['acc1', 'acc2']) {
      const url = buildProxyUrl({ port: proxyPort, token: state.token, accountId: acc, upstreamUrl: `http://127.0.0.1:${upstreamPort}/v.mp4` })
      const u = new URL(url)
      await get(proxyPort, u.pathname + u.search)
    }
    expect(seen).toEqual(['c=1', 'c=2'])
  })

  it('跟随 302 到 CDN，且每一跳都带账号头', async () => {
    const seen = []
    const cdnPort = await listen((req, res) => { seen.push(req.headers.cookie); res.writeHead(200, { 'content-type': 'video/mp4' }); res.end('ok') })
    const originPort = await listen((_req, res) => { res.writeHead(302, { location: `http://127.0.0.1:${cdnPort}/real.mp4` }); res.end() })
    const state = createDriveMediaState()
    state.token = 'e'.repeat(32)
    state.accounts.set('acc1', { headers: { Cookie: 'c=1' } })
    const proxyPort = await listen((req, res) => handleDriveRequest(req, res, state))
    const url = buildProxyUrl({ port: proxyPort, token: state.token, accountId: 'acc1', upstreamUrl: `http://127.0.0.1:${originPort}/v.mp4` })
    const u = new URL(url)

    expect((await get(proxyPort, u.pathname + u.search)).status).toBe(200)
    expect(seen[0]).toBe('c=1')
  })
})
```

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm --filter zplayer-desktop test -- electron/drive-media-service.test.js`
Expected: FAIL — `Failed to resolve import "./drive-media-service.js"`.

- [x] **Step 3: 实现 `drive-media-service.js`**

要点（签名与测试已定，实现按下述语义）：

- 模块级 `state = createDriveMediaState()`、`httpServer`、`currentPort`、`ensureGuard`（同 `webdav-media-service.js` 生命周期写法）。
- `ensureService()`：`bindFirstFree({ createServer: () => http.createServer((req, res) => handleDriveRequest(req, res, state)), window: LOCAL_SERVICE_PORTS.driveMedia })`，绑成功后生成 `state.token = crypto.randomBytes(16).toString('hex')`。
- `signProxyUrl`：`crypto.createHmac('sha256', token).update(`${accountId}\n${upstreamUrl}`).digest('hex').slice(0, 16)`。
- `buildProxyUrl`：`http://127.0.0.1:${port}/drive?token=${token}&acc=${accountId}&u=${base64url(upstreamUrl)}&s=${signProxyUrl(...)}`。
- `handleDriveRequest`：
  - 只接受 `GET`/`HEAD`；`pathname !== '/drive'` → 404。
  - 校验 `token` 等于 `state.token`、账号存在、`u` 可解码且是 http(s)、`s` 与重算值相等；任一失败 403（不请求上游）。
  - 以 `state.accounts.get(acc).headers` 为底，叠加 `Range` / `If-Range`，并强制 `Accept-Encoding: identity`。
  - 用 `node:http` 或 `node:https`（按协议选择）发请求；3xx 且带 `location` 时按 `new URL(location, 当前URL)` 重新请求，最多 3 跳，每跳都带同样的账号头。
  - 非播放列表：`writeHead(上游 statusCode, 透传 content-type/content-length/content-range/accept-ranges/etag/last-modified)` 后 `pipe`。
  - `isPlaylist(url, contentType)`：`/mpegurl/i` 或 pathname 以 `.m3u8` 结尾。播放列表缓冲完整体 → `rewritePlaylist` → 200 + `application/vnd.apple.mpegurl` + `Content-Length`。子 URI 的代理地址用 `req.socket.localPort` 构造：`toProxyUrl = abs => buildProxyUrl({ port: req.socket.localPort, token: state.token, accountId: acc, upstreamUrl: abs })`（不能写死 `currentPort`，测试里是临时端口）。
  - 上游错误/超时 → 502 JSON `{ error }`。
- `rewritePlaylist`：按行处理；`#` 行中匹配 `URI="([^"]+)"` 的全部替换为 `toProxyUrl(resolvePlaylistUri(value, baseUrl))`；非 `#` 非空行同样映射；空行原样。
- `resolvePlaylistUri`：`new URL(ref, baseUrl)`；若 `ref` 是相对引用（不带 scheme）且自身不含 `?`，把 `baseUrl` 的 search 合并进去（对齐 `vite-proxy-whatwg-query-no-inherit` 教训）；绝对 URL 不继承。
- `registerDriveStream`：校验 `accountId` 匹配 `/^[a-z0-9-]{1,64}$/i`、`url` 是 http(s)、`headers` 是值全为 string 的普通对象且键数 ≤ 24、拒绝 `host`/`connection`/`content-length`（小写比较）；通过后 `await ensureService()`，`state.accounts.set(accountId, { headers })`，返回 `{ ok: true, mediaUrl: buildProxyUrl(...) }`。
- `removeDriveAccount` 直接从 Map 删除；`stopDriveMediaService` 清 Map、关 server、重置 token/端口。

- [x] **Step 4: 跑测试确认通过**

Run: `pnpm --filter zplayer-desktop test -- electron/drive-media-service.test.js`
Expected: PASS（8 个用例）。

- [x] **Step 5: 登记端口窗口并修账本测试**

`local-service-kit.js` 的 `LOCAL_SERVICE_PORTS` 追加：

```js
driveMedia: { start: 29090, end: 29109 }, // 网盘媒体代理（cookie 注入 + m3u8 重写，in-process）
```

`local-service-kit.test.js` 中 `expect(w.end).toBeLessThanOrEqual(29089)` 改为 `29109`。

Run: `pnpm --filter zplayer-desktop test -- electron/local-service-kit.test.js`
Expected: PASS。

- [x] **Step 6: 提交**

```bash
git add apps/desktop/electron/drive-media-service.js apps/desktop/electron/drive-media-service.test.js apps/desktop/electron/local-service-kit.js apps/desktop/electron/local-service-kit.test.js
git commit -m "feat(desktop): 网盘媒体代理服务（cookie 注入 + Range 透传 + m3u8 重写）"
```

---

### Task 2: 账号存储 `drive-account-store.js`

**Files:**
- Create: `apps/desktop/electron/drive-account-store.js`
- Create: `apps/desktop/electron/drive-account-store.test.js`

**Interfaces:**
- Consumes: `node:crypto`（`randomUUID`）、`node:fs/promises`
- Produces:
  - `normalizeDriveAccount(input: unknown): { id: string, provider: string, name: string, credential: string }`（非法输入 throw `Error`，消息为中文）
  - `createDriveAccountStore(options: { file: string, pack: (list: Account[]) => string, unpack: (text: string) => Account[] }): { list(): Promise<Account[]>, save(input: unknown): Promise<Account>, remove(id: string): Promise<void> }`

- [x] **Step 1: 写失败测试**

Create `apps/desktop/electron/drive-account-store.test.js`：

```js
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createDriveAccountStore, normalizeDriveAccount } from './drive-account-store.js'

const dirs = []
async function tmpStore() {
  const dir = await mkdtemp(path.join(tmpdir(), 'zplayer-drive-'))
  dirs.push(dir)
  const file = path.join(dir, 'drive-accounts.json')
  const store = createDriveAccountStore({
    file,
    // 测试用可逆编码，并保留 "enc:" 前缀证明落盘内容不是明文
    pack: list => `enc:${Buffer.from(JSON.stringify(list)).toString('base64')}`,
    unpack: text => JSON.parse(Buffer.from(text.replace(/^enc:/, ''), 'base64').toString('utf8')),
  })
  return { dir, file, store }
}
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))) })

describe('normalizeDriveAccount', () => {
  it('缺 id 时生成；provider/name/credential 必填', () => {
    const acc = normalizeDriveAccount({ provider: 'quark', name: '主账号', credential: '__pus=x; __uid=y' })
    expect(acc.id).toMatch(/^[a-z0-9-]{8,64}$/i)
    expect(() => normalizeDriveAccount({ provider: 'quark', name: '', credential: 'x' })).toThrow('账号名称不能为空')
    expect(() => normalizeDriveAccount({ provider: 'quark', name: 'a', credential: '' })).toThrow('凭据不能为空')
  })
})

describe('createDriveAccountStore', () => {
  it('保存后可列出；落盘内容不含明文凭据', async () => {
    const { file, store } = await tmpStore()
    const saved = await store.save({ provider: 'quark', name: '主账号', credential: '__pus=secret' })
    expect(saved.id).toBeTruthy()
    expect(await store.list()).toEqual([saved])
    const raw = await readFile(file, 'utf8')
    expect(raw).not.toContain('__pus=secret')
    expect(raw.startsWith('enc:')).toBe(true)
  })

  it('同 id 保存覆盖；remove 后列表为空', async () => {
    const { store } = await tmpStore()
    const saved = await store.save({ id: 'quark-1', provider: 'quark', name: 'a', credential: 'c1' })
    await store.save({ ...saved, name: 'b' })
    expect((await store.list())[0].name).toBe('b')
    await store.remove('quark-1')
    expect(await store.list()).toEqual([])
  })

  it('文件损坏 / unpack 抛错 → 返回空列表而不是崩溃', async () => {
    const { file, store } = await tmpStore()
    await writeFile(file, 'not-encrypted', 'utf8')
    expect(await store.list()).toEqual([])
  })
})
```

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm --filter zplayer-desktop test -- electron/drive-account-store.test.js`
Expected: FAIL — 模块不存在。

- [x] **Step 3: 实现**

- `normalizeDriveAccount`：`provider` 必须是非空 string（不在此处限定枚举，provider 列表随 shared 扩展）；`name`/`credential` trim 后非空，否则分别 throw `账号名称不能为空` / `凭据不能为空`；`id` 缺省用 `randomUUID()`，否则必须匹配 `/^[a-z0-9-]{1,64}$/i`。
- `list()`：读文件，`unpack`，过滤非法项；文件不存在或 `unpack` 抛错 → `[]`。
- `save()`：`list()` → 按 id 替换或前插 → 写 `pack(list)`。写入用 `写临时文件 + rename` 保证原子性；`mkdir` 递归。
- `remove(id)`：`list()` 过滤后写回。

- [x] **Step 4: 跑测试确认通过**

Run: `pnpm --filter zplayer-desktop test -- electron/drive-account-store.test.js`
Expected: PASS。

- [x] **Step 5: 提交**

```bash
git add apps/desktop/electron/drive-account-store.js apps/desktop/electron/drive-account-store.test.js
git commit -m "feat(desktop): 网盘账号存储（safeStorage 可注入的加密落盘）"
```

---

### Task 3: 平台契约 + Electron 适配器 + IPC/preload

**Files:**
- Modify: `packages/desktop-ui/src/platform/types.ts`
- Modify: `apps/desktop/src/platform/electron.ts`
- Modify: `apps/desktop/src/types/electron.d.ts`
- Modify: `apps/desktop/electron/preload.cjs`
- Modify: `apps/desktop/electron/main.js`
- Test: `apps/desktop/src/platform/electron.test.ts`

**Interfaces:**
- Produces（`@zplayer/desktop-ui` 导出）:

```ts
export interface DesktopDriveAccount {
  id: string
  provider: string
  name: string
  credential: string
}

export interface DesktopDriveStreamRequest {
  accountId: string
  /** provider.resolveStream 返回的完整播放头（含 Cookie）；只在内存，不落盘、不进媒体 URL */
  url: string
  headers: Record<string, string>
}

export interface DesktopDriveBridge {
  listAccounts(): Promise<DesktopDriveAccount[]>
  saveAccount(account: DesktopDriveAccount): Promise<{ ok: boolean, account?: DesktopDriveAccount, error?: string }>
  removeAccount(id: string): Promise<{ ok: boolean }>
  registerStream(input: DesktopDriveStreamRequest): Promise<{ ok: true, mediaUrl: string } | { ok: false, error: string }>
}
```

- `DesktopPlatform` 增加可选字段 `drive?: DesktopDriveBridge`；`DesktopCapabilities` 增加 `drive?: boolean`。
- preload 具名方法：`listDriveAccounts` / `saveDriveAccount` / `removeDriveAccount` / `registerDriveStream`（直接 `ipcRenderer.invoke`，不走通用 `invoke` 白名单）。

- [x] **Step 1: 写失败测试**

在 `apps/desktop/src/platform/electron.test.ts` 的 stub 里补具名方法，并追加用例：

```ts
it('drive 桥：账号 CRUD 与注册流走具名桥，不经 legacy invoke', async () => {
  const api = window.electronAPI as any
  const account = { id: 'quark-1', provider: 'quark', name: '主账号', credential: 'c' }
  api.listDriveAccounts = vi.fn(async () => [account])
  api.saveDriveAccount = vi.fn(async () => ({ ok: true, account }))
  api.removeDriveAccount = vi.fn(async () => ({ ok: true }))
  api.registerDriveStream = vi.fn(async () => ({ ok: true, mediaUrl: 'http://127.0.0.1:29090/drive?x' }))

  const platform = createElectronPlatform()
  expect(platform.capabilities.drive).toBe(true)
  expect(await platform.drive!.listAccounts()).toEqual([account])
  await platform.drive!.saveAccount(account)
  await platform.drive!.removeAccount('quark-1')
  expect(await platform.drive!.registerStream({ accountId: 'quark-1', url: 'https://cdn/v.mp4', headers: { Cookie: 'c' } }))
    .toEqual({ ok: true, mediaUrl: 'http://127.0.0.1:29090/drive?x' })
  expect(api.registerDriveStream).toHaveBeenCalledWith({ accountId: 'quark-1', url: 'https://cdn/v.mp4', headers: { Cookie: 'c' } })
  expect(invoke).not.toHaveBeenCalledWith(expect.stringContaining('drive'), expect.anything())
})
```

并把 `capabilities 按 preload 桥存在性探测` 用例补一行：`vi.stubGlobal('window', {})` 后 `expect(browserPlatform.capabilities.drive).toBe(false)`。

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm --filter zplayer-desktop test -- src/platform/electron.test.ts`
Expected: FAIL — `platform.drive` 为 undefined。

- [x] **Step 3: 改契约与适配器**

- `types.ts` 按上方 Interfaces 增加类型；`DesktopPlatform` 加 `drive?: DesktopDriveBridge`；`DesktopCapabilities` 加 `drive?: boolean`。
- `electron.ts`：`capabilities` 增加 `drive: bridgePresent`；返回对象增加：

```ts
drive: {
  listAccounts: () => api().listDriveAccounts(),
  saveAccount: account => api().saveDriveAccount(account),
  removeAccount: id => api().removeDriveAccount(id),
  registerStream: input => api().registerDriveStream(input),
},
```

- [x] **Step 4: 跑测试确认通过**

Run: `pnpm --filter zplayer-desktop test -- src/platform/electron.test.ts`
Expected: PASS。

- [x] **Step 5: 接 preload / main / 类型声明**

- `preload.cjs` 的 `exposeInMainWorld` 对象追加四个具名方法（注释说明：新功能不走 legacy 白名单）。
- `types/electron.d.ts` 的 `ElectronAPI` 追加对应方法声明（`registerDriveStream` 返回 `{ ok: true, mediaUrl: string } | { ok: false, error: string }`）。
- `main.js`：
  - import `createDriveAccountStore`、`registerDriveStream`、`removeDriveAccount`、`stopDriveMediaService`。
  - 与现有 `zplayer:webdav-config:*` handlers 放在同一区域（模块顶层；`app.getPath('userData')` 在 ready 前即可用）创建 store：

```js
const driveAccountStore = createDriveAccountStore({
  file: path.join(app.getPath('userData'), 'drive-accounts.json'),
  pack: list => safeStorage?.isEncryptionAvailable?.()
    ? `enc:${safeStorage.encryptString(JSON.stringify(list)).toString('base64')}`
    : `raw:${JSON.stringify(list)}`,
  unpack: (text) => {
    if (text.startsWith('enc:')) return JSON.parse(safeStorage.decryptString(Buffer.from(text.slice(4), 'base64')))
    if (text.startsWith('raw:')) return JSON.parse(text.slice(4))
    throw new Error('unknown drive account file format')
  },
})
```

  - 注册四个 `ipcMain.handle`（统一 try/catch → `{ ok: false, error }`；`remove` 同时调 `removeDriveAccount(String(id))` 清代理头表）。
  - `app.on('will-quit')` 追加 `stopDriveMediaService()`。

- [x] **Step 6: 语法/类型校验**

Run: `pnpm --filter zplayer-desktop check:electron && pnpm --filter zplayer-desktop typecheck && pnpm --filter @zplayer/desktop-ui typecheck`
Expected: 全部 0 退出。

- [x] **Step 7: 提交**

```bash
git add packages/desktop-ui/src/platform/types.ts apps/desktop/src/platform/electron.ts apps/desktop/src/platform/electron.test.ts apps/desktop/src/types/electron.d.ts apps/desktop/electron/preload.cjs apps/desktop/electron/main.js
git commit -m "feat(desktop): DesktopDriveBridge 强类型桥 + 账号/流 IPC 接线"
```

---

### Task 4: 浏览 composable +「网盘文件」tab

**Files:**
- Create: `packages/desktop-ui/src/views/drive/useDriveBrowser.ts`
- Create: `packages/desktop-ui/src/views/drive/useDriveBrowser.test.ts`
- Create: `packages/desktop-ui/src/views/drive/DriveTab.vue`
- Modify: `packages/desktop-ui/src/views/LocalPlay.vue`

**Interfaces:**
- Consumes: `getDesktopPlatform()`、`getDriveProvider` / `DriveEntry` / `DriveAccount`（`@zplayer/shared/drive`）
- Produces:
  - `useDriveBrowser(options: { provider: DriveProvider, account: () => DriveAccount | null, pageSize?: number })` 返回：
    - `entries: Ref<DriveEntry[]>`
    - `stack: Ref<Array<{ fileId: string, name: string }>>`（初始 `[{ fileId: '0', name: '根目录' }]`）
    - `pathLabel: ComputedRef<string>`（`根目录 / 电影 / 2024`）
    - `loading: Ref<boolean>`、`error: Ref<string>`
    - `load(): Promise<void>`、`enter(entry: DriveEntry): Promise<void>`、`up(): Promise<void>`
  - `DriveTab` emits: `play: [{ label: string, url: string, resumeKey: string, kind: 'file' | 'hls' }]`

- [x] **Step 1: 写失败测试**

Create `packages/desktop-ui/src/views/drive/useDriveBrowser.test.ts`：

```ts
import { describe, expect, it, vi } from 'vitest'
import { useDriveBrowser } from './useDriveBrowser'
import type { DriveAccount, DriveEntry, DriveProvider } from '@zplayer/shared/drive'

const account: DriveAccount = { id: 'quark-1', provider: 'quark', name: 'a', credential: 'c' }
const folder: DriveEntry = { provider: 'quark', accountId: 'quark-1', driveId: 'quark', fileId: 'f1', parentFileId: '0', name: '电影', type: 'folder', size: 0 }

function fakeProvider(pages: Record<string, DriveEntry[]>): DriveProvider {
  return {
    id: 'quark',
    label: '夸克',
    list: vi.fn(async (_acc, parent) => ({ entries: pages[parent ?? '0'] ?? [], hasMore: false })),
    get: vi.fn(),
    search: vi.fn(async () => []),
    resolveStream: vi.fn(),
  } as unknown as DriveProvider
}

describe('useDriveBrowser', () => {
  it('load 列根目录；enter 进入子目录并更新面包屑；up 返回上一级', async () => {
    const provider = fakeProvider({ '0': [folder], 'f1': [{ ...folder, fileId: 'v1', name: '片子.mp4', type: 'file' }] })
    const browser = useDriveBrowser({ provider, account: () => account })

    await browser.load()
    expect(browser.entries.value.map(e => e.name)).toEqual(['电影'])
    expect(browser.pathLabel.value).toBe('根目录')

    await browser.enter(folder)
    expect(browser.pathLabel.value).toBe('根目录 / 电影')
    expect(provider.list).toHaveBeenLastCalledWith(account, 'f1', { page: 1, pageSize: 100 })

    await browser.up()
    expect(browser.pathLabel.value).toBe('根目录')
    expect(browser.entries.value.map(e => e.name)).toEqual(['电影'])
  })

  it('provider 抛错时写入 error，loading 复位', async () => {
    const provider = fakeProvider({})
    ;(provider.list as any).mockRejectedValueOnce(new Error('Cookie 已失效'))
    const browser = useDriveBrowser({ provider, account: () => account })
    await browser.load()
    expect(browser.error.value).toBe('Cookie 已失效')
    expect(browser.loading.value).toBe(false)
  })
})
```

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui test -- views/drive/useDriveBrowser.test.ts`
Expected: FAIL — 模块不存在。

- [x] **Step 3: 实现 composable**

- `load()`：`account()` 为空 → `error = '请先添加网盘账号'` 并返回；`loading = true`，清 error，`provider.list(account, 栈顶 fileId, { page: 1, pageSize: options.pageSize ?? 100 })`，结果写入 `entries`；catch 时 `error = err.message`，`entries = []`；finally `loading = false`。
- `enter(entry)`：非 folder 直接返回；push `{ fileId: entry.fileId, name: entry.name }` 后 `load()`。
- `up()`：栈长度 > 1 才 pop，然后 `load()`。

- [x] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui test -- views/drive/useDriveBrowser.test.ts`
Expected: PASS。

- [x] **Step 5: 写 `DriveTab.vue`**

结构（Naive UI，与 `LocalPlay.vue` 现有风格一致）：
- 顶部：账号下拉（`platform.drive.listAccounts()`）+「添加账号」表单（名称、Cookie 文本域、说明「浏览器登录 pan.quark.cn → DevTools → Network → Cookie 请求头」）。保存前用 `provider.list(account, '0')` 验证 Cookie；成功后 `platform.drive.saveAccount(...)`。
- 中部：面包屑（`pathLabel` + 上级按钮）、搜索框（`provider.search`）、文件列表（目录可点进入；文件按视频扩展名显示播放按钮）。
- 播放：`provider.resolveStream(account, fileId)` → `platform.drive.registerStream({ accountId, url: stream.url, headers: stream.headers })` → `emit('play', { label: name, url: mediaUrl, resumeKey: 'drive:' + accountId + ':' + fileId, kind })`。`kind` 按扩展名：`.m3u8` → `'hls'`，其余 → `'file'`。
- 格式门控（Chromium 只能解 mp4/m4v/webm/mov + HLS）：`.mkv/.avi/.wmv/.flv/.ts` 等封装直接标灰并提示「浏览器不支持该封装，请下载后播放」，不发播放事件——避免用户点了得到黑屏。
- 门控：`!getDesktopPlatform().drive` → 显示「网盘播放需要桌面流服务，此版本暂未开放」（同 LocalPlay WebDAV 的诚实降级文案）。
- 错误：`registerStream.ok === false` 或 `resolveStream` 抛错 → 页内 `hint` 展示原始错误（含「请重新登录」提示映射）。

- [x] **Step 6: 接进 `LocalPlay.vue`**

- `tab` 类型改 `'local' | 'webdav' | 'drive'`；tabs 行加「网盘文件」按钮。
- `<DriveTab v-else-if="tab === 'drive'" @play="onDrivePlay" />`；`onDrivePlay({ label, url, resumeKey, kind })`：`flushResume()` → 设置 `resumeKey` → `current = { label, url }`（复用现有 `<video>` 与续播逻辑）。
- HLS 播放：`current` 增加 `kind`；`kind === 'hls'` 时 `nextTick` 后用 `import('hls.js')` 的 `Hls` 挂到现有 `videoEl`（`hls.attachMedia(videoEl)` → `hls.loadSource(url)`；`Hls.isSupported()` 为 false 时提示「当前环境不支持 HLS」）。切换视频 / `onUnmounted` 前 `hls.destroy()` 并把 `currentTime` 续播点写回 `videoEl` 后再挂载——直接复用现有 `onVideoLoadedMetadata` 续播逻辑（hls.js 触发 `loadedmetadata` 后同样生效）。

- [x] **Step 7: 校验**

Run: `pnpm --filter @zplayer/desktop-ui typecheck && pnpm --filter zplayer-desktop test -- src/platform/electron.test.ts`
Expected: 0 退出 + PASS。

- [x] **Step 8: 提交**

```bash
git add packages/desktop-ui/src/views/drive packages/desktop-ui/src/views/LocalPlay.vue
git commit -m "feat(desktop-ui): 本地播放页新增「网盘文件」tab（浏览/搜索/播放）"
```

---

### Task 5: 真机验证与文档收尾

**Files:**
- Modify: `docs/adr/0007-drive-native-provider.md`（状态段补实现进度）
- Modify: `GLOSSARY.md`（如有新术语，如「媒体代理签名 URL」）

- [x] **Step 1: 全量回归（2026-12-04 macOS 修复后 PASS）**

Run: `pnpm --filter zplayer-desktop test && pnpm --filter @zplayer/desktop-ui test && pnpm verify:desktop-platform`
Expected: 全部 PASS，边界检查 `Desktop platform boundary OK`。

- [ ] **Step 2: 手动验证（必须真 Electron，待真机验证）**

Run: `pnpm dev:desktop`

清单：
1. 本地播放页出现第三个 tab「网盘文件」。
2. 粘贴真实夸克 Cookie 保存 → 关掉应用重开 → 账号仍在（加密文件 `userData/drive-accounts.json` 以 `enc:` 开头）。
3. 浏览根目录 → 进子目录 → 上级返回 → 搜索关键字有结果。
4. 播放 `.mp4`：能出画面、拖动进度条不从头拉（DevTools Network 里 `/drive` 请求带 `Range`，响应 206）。
5. 播放 `.m3u8`（若有）：分片请求全部打到 `127.0.0.1:<port>/drive`，不再直连 CDN。
6. 删除账号后再次播放旧标签页 → 代理返回 403（账号头已清）。

- [ ] **Step 3: 更新文档并提交**

```bash
git add docs/adr/0007-drive-native-provider.md GLOSSARY.md
git commit -m "docs(drive): 补充桌面端媒体代理与账号存储实现说明"
```