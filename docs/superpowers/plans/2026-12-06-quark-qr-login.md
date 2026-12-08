# 夸克网盘扫码登录 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 桌面端 `本地播放 → 网盘文件` 支持夸克扫码登录与“重新扫码”覆盖当前账号，凭据由主进程完成 CAS 交换后交给 safeStorage 存储；粘贴 Cookie 保留为兜底。

**Architecture:** 主进程新增 `quark-qr-protocol.js`（纯协议：二维码 token、轮询状态、重定向/Set-Cookie 交换）与 `quark-auth-service.js`（会话生命周期 + 保存）。渲染层通过新增的 `DesktopDriveAuthBridge` 只拿 `qrContent` 和状态，用 `qrcode` 展示二维码并每 2s 轮询；`DriveTab` 增加扫码面板，现有账号/浏览/播放链路不改。

**Tech Stack:** Electron 40 主进程（Node fetch）、Vue 3 `<script setup>`、TypeScript、Vitest、`qrcode@1.5.4`、`@zplayer/shared/drive`、safeStorage。

**Spec:** `docs/superpowers/specs/2026-12-06-quark-qr-login-design.md`

## Global Constraints

- 只做 Electron；Tauri / mobile 不写桩，`driveAuth` 能力缺席时 UI 自动退回粘贴 Cookie。
- 扫码交换只在主进程完成；渲染层不得直接请求 `uop.quark.cn` / `pan.quark.cn`。
- 新功能走 preload 具名桥 + `DesktopPlatform` 强类型契约，禁止 `legacy.invoke`。
- QR token、Cookie、`service_ticket` 不得写入日志、localStorage、遥测或错误文案。`service_ticket` 只允许作为 CAS `account/info?st=…` 的协议参数出现（协议要求），不得拼进任何其他 URL。
- safeStorage 不可用时拒绝保存，绝不降级明文；`start()` 前置检查，不显示二维码。
- 代码注释用中文；不新增运行时依赖；不新增本地监听端口。
- 不改 `packages/shared/src/drive/providers/quark.ts`、`drive-media-service.js`、`drive-account-store.js`、`LOCAL_SERVICE_PORTS`。
- 同一时刻只允许一个扫码会话；`start` 会废弃旧会话。
- 所有命令从仓库根目录执行。
- 代码不自动提交：每个 Task 完成、测试通过后先报告结果等待用户审核，再执行该 Task 的 commit 步骤（memory: `feedback-no-auto-commit-code`）。

## Review Focus

- **取消/关闭发生在 `service_ticket → cookie` 交换途中**：用户期望取消后不再保存账号；Task 2 的 “交换进行中 cancel 不落盘” 测试锁定。
- **上游返回畸形 `Location` 或超过 6 跳重定向**：用户期望看到可读错误而不是挂起；Task 1 的畸形 Location / maxHops 测试锁定。
- **扫码期间网络抖动**：用户期望二维码不失效、恢复后仍能确认一次；Task 2 的 “瞬时错误后下一次 poll 成功” 测试锁定。
- **系统密钥链不可用**：用户期望在扫码前就被拒绝，而不是扫完才发现存不了；Task 2 的 `canPersist=false` 测试锁定。
- **用户刷新二维码后旧会话又确认**：旧会话不得保存第二个账号，也不得覆盖新会话；Task 2 的 “start 废弃旧会话且旧 poll 不保存” 测试锁定。

---

### Task 1: CAS 协议纯函数与 Cookie 交换

**Files:**
- Create: `apps/desktop/electron/quark-qr-protocol.js`
- Create: `apps/desktop/electron/quark-qr-protocol.test.js`

**Interfaces:**
- Produces:
  - `QUARK_QR_PROFILE`：`{ casBase, clientId, qrContent(token), accountInfoUrl(ticket), referer, userAgent, redirectHosts, cookieKeys }`
  - `isAllowedRedirectHost(url: string, allowed?: string[]): boolean`
  - `absorbSetCookie(jar: Map<string, string>, raw: string): void`
  - `buildQuarkCookie(jar: Map<string, string>): string`
  - `isValidQuarkCredential(cookie: string): boolean`
  - `parseQrToken(body: unknown): string | null`
  - `parsePollResult(body: unknown): { status: 'waiting' | 'confirmed' | 'expired', serviceTicket?: string }`
  - `exchangeQrCookie(input: { fetchImpl: Function, serviceTicket: string, maxHops?: number, signal?: AbortSignal }): Promise<{ cookie: string }>`（失败 throw 中文 `Error`）

- [ ] **Step 1: 写失败测试**

Create `apps/desktop/electron/quark-qr-protocol.test.js`：

```js
import { describe, expect, it, vi } from 'vitest'
import {
  absorbSetCookie, buildQuarkCookie, exchangeQrCookie,
  isAllowedRedirectHost, isValidQuarkCredential, parsePollResult, parseQrToken,
} from './quark-qr-protocol.js'

const HOSTS = ['pan.quark.cn', 'quark.cn', 'uop.quark.cn']

function resp(status, { location, setCookie = [], body = {} } = {}) {
  const headers = new Map()
  if (location) headers.set('location', location)
  return {
    status,
    headers: {
      get: name => headers.get(name) ?? null,
      getSetCookie: () => setCookie,
    },
    text: async () => JSON.stringify(body),
  }
}

describe('isAllowedRedirectHost', () => {
  it('精确 host / 点后缀放行，http 与跨域拒绝', () => {
    expect(isAllowedRedirectHost('https://pan.quark.cn/x', HOSTS)).toBe(true)
    expect(isAllowedRedirectHost('https://dl.quark.cn/x', HOSTS)).toBe(true)
    expect(isAllowedRedirectHost('https://evil-quark.cn/x', HOSTS)).toBe(false)
    expect(isAllowedRedirectHost('http://pan.quark.cn/x', HOSTS)).toBe(false)
  })
})

describe('Set-Cookie jar', () => {
  it('非空覆盖；Max-Age<=0 / 过期 Expires 删除；空值无删除标记忽略', () => {
    const jar = new Map()
    absorbSetCookie(jar, '__pus=p1; Path=/')
    absorbSetCookie(jar, '__pus=p2; Path=/') // 后到非空覆盖
    absorbSetCookie(jar, '__uid=u; Path=/')
    absorbSetCookie(jar, '__uid=; Max-Age=0') // 删除已有值
    absorbSetCookie(jar, '__kps=k; Path=/')
    absorbSetCookie(jar, '__kps=; Expires=Wed, 01 Jan 2020 00:00:00 GMT') // 过期删除
    absorbSetCookie(jar, '__puus=; Path=/') // 空值但无删除标记 → 忽略
    expect(buildQuarkCookie(jar)).toBe('__pus=p2')
  })
})

describe('parse', () => {
  it('QR token 与轮询状态映射', () => {
    expect(parseQrToken({ data: { members: { token: 't1' } } })).toBe('t1')
    expect(parseQrToken({})).toBe(null)
    expect(parsePollResult({ status: 50004001 })).toEqual({ status: 'waiting' })
    expect(parsePollResult({ status: 50004002 })).toEqual({ status: 'expired' })
    expect(parsePollResult({ status: 50004002, message: 'Token 过期' })).toEqual({ status: 'expired' })
    expect(parsePollResult({ status: 2000000, data: { members: { service_ticket: 'st' } } }))
      .toEqual({ status: 'confirmed', serviceTicket: 'st' })
  })
})

describe('exchangeQrCookie', () => {
  it('跟随 302 收集 __pus/__uid/__kps，拼出完整凭据', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(resp(302, {
        location: 'https://pan.quark.cn/account/info/next',
        setCookie: ['__pus=p; Path=/'],
      }))
      .mockResolvedValueOnce(resp(200, {
        setCookie: ['__uid=u; Path=/', '__kps=k; Path=/'],
      }))
    const result = await exchangeQrCookie({ fetchImpl, serviceTicket: 'st' })
    expect(result.cookie).toBe('__pus=p; __uid=u; __kps=k')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[0][0]).toBe('https://pan.quark.cn/account/info?st=st&fr=pc&platform=pc')
    expect(fetchImpl.mock.calls[0][1].headers['User-Agent']).toContain('Chrome')
    expect(fetchImpl.mock.calls[0][1].headers.Referer).toBe('https://pan.quark.cn/')
  })

  it('重定向到非白名单 host 立即失败，不请求下一跳', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(resp(302, { location: 'https://evil.example/x' }))
    await expect(exchangeQrCookie({ fetchImpl, serviceTicket: 'st' })).rejects.toThrow(/主机/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('畸形 Location 与超过 maxHops 都给出可读错误', async () => {
    const malformed = vi.fn().mockResolvedValueOnce(resp(302, { location: 'http://[' }))
    await expect(exchangeQrCookie({ fetchImpl: malformed, serviceTicket: 'st' })).rejects.toThrow(/重定向地址无效/)

    const loop = vi.fn(async () => resp(302, { location: 'https://pan.quark.cn/loop' }))
    await expect(exchangeQrCookie({ fetchImpl: loop, serviceTicket: 'st', maxHops: 2 })).rejects.toThrow(/重定向次数过多/)
  })

  it('缺少 __pus 或 (__uid|__kps) 拒绝', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(resp(200, { setCookie: ['__uid=u; Path=/'] }))
    await expect(exchangeQrCookie({ fetchImpl, serviceTicket: 'st' })).rejects.toThrow(/凭据不完整/)
    expect(isValidQuarkCredential('__pus=p; __uid=u')).toBe(true)
    expect(isValidQuarkCredential('__uid=u')).toBe(false)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter zplayer-desktop test -- electron/quark-qr-protocol.test.js`
Expected: FAIL — `Failed to resolve import "./quark-qr-protocol.js"`.

- [ ] **Step 3: 实现 `quark-qr-protocol.js`**

按下列语义写实现（常量值逐字取自 spec §5.1）：

- `QUARK_QR_PROFILE.casBase = 'https://uop.quark.cn/cas/ajax'`，`clientId = '532'`；`qrContent(token)` 返回 `https://su.quark.cn/4_eMHBJ?token=<encodeURIComponent(token)>&client_id=532&v=1.2&uc_param_str=`；`accountInfoUrl(ticket)` 返回 `https://pan.quark.cn/account/info?st=<encodeURIComponent(ticket)>&fr=pc&platform=pc`；`referer = 'https://pan.quark.cn/'`；UA 用 spec 表里的 macOS Chrome 124；`redirectHosts = HOSTS`；`cookieKeys = ['__pus','__uid','__kps','__ktd','__puus','_UP_A4A_11_','_UP_D_']`。
- `isAllowedRedirectHost`：`new URL` 解析失败或协议非 `https:` → false；hostname 小写后等于任一项或以 `.<item>` 结尾 → true。
- `absorbSetCookie`：取分号前第一段 `k=v`；值非空 → `jar.set(k, v)`；值为空且后续属性含 `max-age<=0` 或 `expires` 时间 <= now → `jar.delete(k)`；值为空且无删除标记 → 忽略。`Number('')` 视为非法、不删除。
- `buildQuarkCookie`：按 `cookieKeys` 顺序取 jar 中存在的 key，`k=v` 用 `'; '` 连接。
- `isValidQuarkCredential`：解析 cookie 的 `k=v`，要求有非空 `__pus` 且有非空 `__uid` 或 `__kps`。
- `parseQrToken`：`body?.data?.members?.token` 为字符串且非空时返回，否则 null。
- `parsePollResult`：`status === 2000000` 且 `data.members.service_ticket` 非空 → confirmed；`status === 50004002` 或 `message` 命中 `/expire|invalid|过期|失效/i` → expired；其余 waiting。
- `exchangeQrCookie`：从 `accountInfoUrl(serviceTicket)` 起，最多 `maxHops ?? 6` 跳；每跳先 `isAllowedRedirectHost`，失败 throw `重定向到了非夸克主机，已中止`；`fetchImpl(url, { method: 'GET', headers: { 'User-Agent': UA, 'Referer': referer }, redirect: 'manual', signal })`；吸收 `res.headers.getSetCookie()`；3xx+location → `new URL(location, 当前)`，解析失败 throw `重定向地址无效`；非 3xx 结束；循环结束仍未结束 throw `重定向次数过多`；最后 `buildQuarkCookie` + `isValidQuarkCredential`，失败 throw `扫码登录返回的凭据不完整，请重试或改用粘贴 Cookie`。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter zplayer-desktop test -- electron/quark-qr-protocol.test.js`
Expected: PASS。

- [ ] **Step 5: 语法检查**

Run: `node --check apps/desktop/electron/quark-qr-protocol.js`
Expected: exit 0。

- [ ] **Step 6: 提交**

```bash
git add apps/desktop/electron/quark-qr-protocol.js apps/desktop/electron/quark-qr-protocol.test.js
git commit -m "feat(desktop): 夸克扫码协议纯函数（CAS 状态解析 / 重定向白名单 / Set-Cookie 交换）"
```

---

### Task 2: 主进程扫码会话服务

**Files:**
- Create: `apps/desktop/electron/quark-auth-service.js`
- Create: `apps/desktop/electron/quark-auth-service.test.js`
- Consumes: Task 1 的 `quark-qr-protocol.js`

**Interfaces:**
- Produces `createQuarkAuthService(deps)`：
  - `deps`: `{ fetchImpl, saveAccount(input), canPersist(), now? = Date.now, randomId? = () => crypto.randomUUID(), requestTimeoutMs? = 15000, sessionTtlMs? = 120000 }`
  - `start(input?: { name?: string, accountId?: string })` → `Promise<{ ok: true, sessionId, qrContent, expiresAt } | { ok: false, error }>`
  - `poll(sessionId: string)` → `Promise<{ ok: true, status: 'waiting'|'confirmed'|'expired', account?: { id, provider, name } } | { ok: false, error, terminal: boolean }>`（`terminal` **恒为布尔**：瞬时错误 `false`，交换/保存失败、已取消/已过期等会话已删除的情况 `true`）
  - `cancel(sessionId: string)` → `{ ok: true }`
  - `stop()` → `void`

- [ ] **Step 1: 写失败测试**

Create `apps/desktop/electron/quark-auth-service.test.js`：

```js
import { describe, expect, it, vi } from 'vitest'
import { createQuarkAuthService } from './quark-auth-service.js'

function json(status, body) {
  return { status, ok: status < 400, text: async () => JSON.stringify(body) }
}

function raw(status, { location, setCookie = [] } = {}) {
  const headers = new Map()
  if (location) headers.set('location', location)
  return { status, headers: { get: n => headers.get(n) ?? null, getSetCookie: () => setCookie } }
}

function deferred() {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

/** poll 直接进入 confirmed：轮询给 ticket，account/info 给三枚 cookie。gate 用于挂起交换。 */
function confirmedFetch({ gate, setCookie = ['__pus=p; Path=/', '__uid=u; Path=/', '__kps=k; Path=/'] } = {}) {
  return vi.fn(async (url) => {
    if (String(url).includes('getTokenForQrcodeLogin')) return json(200, { data: { members: { token: 't1' } } })
    if (String(url).includes('getServiceTicketByQrcodeToken')) {
      return json(200, { status: 2000000, data: { members: { service_ticket: 'st' } } })
    }
    if (String(url).includes('account/info')) {
      if (gate) await gate.promise
      return raw(200, { setCookie })
    }
    return json(200, {})
  })
}

function makeService(overrides = {}) {
  let now = 1_000_000
  let seq = 0
  const fetchImpl = overrides.fetchImpl ?? vi.fn(async (url) => {
    if (String(url).includes('getTokenForQrcodeLogin')) return json(200, { data: { members: { token: 't1' } } })
    if (String(url).includes('getServiceTicketByQrcodeToken')) return json(200, { status: 50004001 })
    return json(200, {})
  })
  const saveAccount = overrides.saveAccount ?? vi.fn(async input => ({ ...input, id: input.id || 'new-id' }))
  const service = createQuarkAuthService({
    fetchImpl,
    saveAccount,
    canPersist: overrides.canPersist ?? (() => true),
    now: () => now,
    randomId: overrides.randomId ?? (() => overrides.sessionId ?? `s${++seq}`),
  })
  return { service, fetchImpl, saveAccount, advance: ms => { now += ms } }
}

describe('createQuarkAuthService', () => {
  it('canPersist=false 时不请求 CAS，直接返回错误', async () => {
    const { service, fetchImpl } = makeService({ canPersist: () => false })
    const r = await service.start({})
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/密钥链/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('start token 缺失 → ok:false，不创建会话', async () => {
    const fetchImpl = vi.fn(async () => json(200, {}))
    const { service } = makeService({ fetchImpl })
    const r = await service.start({})
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/二维码/)
    expect((await service.poll('s1')).ok).toBe(false)
  })

  it('start 拿 token；waiting → confirmed 并保存（accountId 透传）', async () => {
    let pollCount = 0
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('getTokenForQrcodeLogin')) return json(200, { data: { members: { token: 't1' } } })
      if (String(url).includes('getServiceTicketByQrcodeToken')) {
        pollCount++
        return pollCount === 1
          ? json(200, { status: 50004001 })
          : json(200, { status: 2000000, data: { members: { service_ticket: 'st' } } })
      }
      if (String(url).includes('account/info')) return raw(200, { setCookie: ['__pus=p; Path=/', '__uid=u; Path=/', '__kps=k; Path=/'] })
      return json(200, {})
    })
    const { service, saveAccount } = makeService({ fetchImpl })
    const started = await service.start({ name: '主号', accountId: 'a1' })
    expect(started.ok).toBe(true)
    expect(started.qrContent).toContain('token=t1')
    expect(started.qrContent).toContain('client_id=532')
    expect(started.expiresAt).toBe(1_120_000)

    expect(await service.poll('s1')).toEqual({ ok: true, status: 'waiting' })
    expect(await service.poll('s1')).toEqual({
      ok: true,
      status: 'confirmed',
      account: { id: 'a1', provider: 'quark', name: '主号' },
    })
    expect(saveAccount).toHaveBeenCalledWith({ id: 'a1', provider: 'quark', name: '主号', credential: '__pus=p; __uid=u; __kps=k' })
  })

  it('过期会话返回 expired 并删除；旧会话 poll 不再保存', async () => {
    const { service, advance, saveAccount } = makeService()
    await service.start({})
    advance(130_000)
    expect(await service.poll('s1')).toEqual({ ok: true, status: 'expired' })
    const after = await service.poll('s1')
    expect(after.ok).toBe(false)
    expect(after.error).toMatch(/取消或过期/)
    expect(saveAccount).not.toHaveBeenCalled()
  })

  it('并发 poll：第二次直接 waiting，上游只请求一次', async () => {
    const gate = deferred()
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('getTokenForQrcodeLogin')) return json(200, { data: { members: { token: 't1' } } })
      if (String(url).includes('getServiceTicketByQrcodeToken')) {
        await gate.promise
        return json(200, { status: 50004001 })
      }
      return json(200, {})
    })
    const { service } = makeService({ fetchImpl })
    await service.start({})
    const first = service.poll('s1')
    const second = service.poll('s1')
    expect(await second).toEqual({ ok: true, status: 'waiting' })
    expect(fetchImpl.mock.calls.filter(c => String(c[0]).includes('getServiceTicketByQrcodeToken')).length).toBe(1)
    gate.resolve()
    expect(await first).toEqual({ ok: true, status: 'waiting' })
  })

  it('cancel 后 poll → 已取消/过期，且不再请求上游', async () => {
    const { service, fetchImpl } = makeService()
    await service.start({})
    service.cancel('s1')
    const r = await service.poll('s1')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/取消或过期/)
    expect(fetchImpl.mock.calls.filter(c => String(c[0]).includes('getServiceTicketByQrcodeToken')).length).toBe(0)
  })

  it('瞬时 poll 错误保留会话，下一次可继续到 confirmed', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json(200, { data: { members: { token: 't1' } } }))
      .mockRejectedValueOnce(new Error('net down __pus=secret'))
    const { service, saveAccount } = makeService({ fetchImpl })
    await service.start({})
    const first = await service.poll('s1')
    expect(first.ok).toBe(false)
    expect(first.error).not.toContain('__pus')
    expect(first.terminal).toBe(false)
    fetchImpl.mockImplementation(confirmedFetch())
    expect((await service.poll('s1')).status).toBe('confirmed')
    expect(saveAccount).toHaveBeenCalledTimes(1)
  })

  it('交换进行中 cancel：不保存账号', async () => {
    const gate = deferred()
    const fetchImpl = confirmedFetch({ gate })
    const saveAccount = vi.fn(async () => ({ id: 'x', provider: 'quark', name: 'n' }))
    const service = createQuarkAuthService({
      fetchImpl, saveAccount, canPersist: () => true,
      now: () => 1_000_000, randomId: () => 's1',
    })
    await service.start({ name: 'n' })
    const polling = service.poll('s1')
    await vi.waitFor(() => expect(fetchImpl.mock.calls.some(c => String(c[0]).includes('account/info'))).toBe(true))
    service.cancel('s1')
    gate.resolve()
    expect((await polling).ok).toBe(false)
    expect(saveAccount).not.toHaveBeenCalled()
  })

  it('start 第二次废弃旧会话，旧 poll 不保存', async () => {
    const { service, saveAccount } = makeService()
    const first = await service.start({ name: '旧' })
    await service.start({ name: '新' })
    expect((await service.poll(first.sessionId)).ok).toBe(false)
    expect(saveAccount).not.toHaveBeenCalled()
  })

  it('saveAccount 抛错 → 会话删除，错误不泄漏凭据', async () => {
    const saveAccount = vi.fn(async () => { throw new Error('密钥链不可用 __pus=secret') })
    const { service } = makeService({ fetchImpl: confirmedFetch(), saveAccount })
    await service.start({})
    const failed = await service.poll('s1')
    expect(failed.ok).toBe(false)
    expect(failed.error).not.toContain('__pus')
    expect(failed.terminal).toBe(true)
    expect((await service.poll('s1')).ok).toBe(false)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter zplayer-desktop test -- electron/quark-auth-service.test.js`
Expected: FAIL — `Failed to resolve import "./quark-auth-service.js"`.

- [ ] **Step 3: 实现 `quark-auth-service.js`**

实现要点（逐项对齐 spec §5.2）：

- 引入 `quark-qr-protocol.js` 的 `QUARK_QR_PROFILE`、`parseQrToken`、`parsePollResult`、`exchangeQrCookie`。
- `start()`：`canPersist()` false → 返回密钥链错误；`stop()` 旧会话；用 `fetchImpl` 请求 token（`requestTimeoutMs` 超时，响应文本上限 64KB，非 JSON 失败）；`parseQrToken` 为空 → `获取二维码失败，请重试`；生成 `sessionId` 与 `expiresAt = now() + sessionTtlMs`；返回。
- `poll()`：按 spec §5.2 的分支实现；会话不存在 → `{ ok:false, error:'二维码已取消或过期，请重新获取', terminal:true }`；`busy` → waiting；瞬时错误 → 保留会话并返回 `{ ok:false, error:'网络波动，请稍后重试', terminal:false }`（不要把底层 `err.message` 拼进错误，避免泄漏 Cookie）；confirmed → `exchangeQrCookie` → 检查 `cancelled` → `saveAccount({ id: accountId, provider:'quark', name, credential: cookie })` → 删除会话并返回**保存后的账号**（`id` 以 `saveAccount` 返回值为准——新增账号时 store 会生成 UUID，不能用入参的 undefined）；交换/保存失败 → 删除会话并返回 `{ ok:false, error: 稳定中文, terminal:true }`。
- `cancel()`：`cancelled = true` + `AbortController.abort()`；幂等。
- `stop()`：abort 全部会话并清表。
- 每个请求带独立 `AbortController`，`signal` 传给 fetch 和 `exchangeQrCookie`。
- 返回给渲染层的账号对象**不含 credential**。
- 所有对外方法 `try/catch` 兜底。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter zplayer-desktop test -- electron/quark-auth-service.test.js`
Expected: PASS。

- [ ] **Step 5: 语法与既有网盘测试回归**

Run: `node --check apps/desktop/electron/quark-auth-service.js && pnpm --filter zplayer-desktop test -- electron/quark-auth-service.test.js electron/drive-account-store.test.js electron/drive-media-service.test.js`
Expected: exit 0 + PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/desktop/electron/quark-auth-service.js apps/desktop/electron/quark-auth-service.test.js
git commit -m "feat(desktop): 夸克扫码会话服务（轮询/取消/过期/保存，凭据不泄漏）"
```

---

### Task 3: 平台契约、preload 与 IPC 接线

**Files:**
- Modify: `packages/desktop-ui/src/platform/types.ts`
- Modify: `apps/desktop/src/platform/electron.ts`
- Modify: `apps/desktop/src/types/electron.d.ts`
- Modify: `apps/desktop/electron/preload.cjs`
- Modify: `apps/desktop/electron/main.js`
- Test: `apps/desktop/src/platform/electron.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `createQuarkAuthService({ fetchImpl, saveAccount, canPersist })`
- Produces:
  - `DesktopDriveAuthBridge` 三个方法（见 spec §5.3）
  - `DesktopPlatform.driveAuth?`、`DesktopCapabilities.driveAuth?`
  - preload 具名方法 `startQuarkLogin(input)` / `pollQuarkLogin(sessionId)` / `cancelQuarkLogin(sessionId)`
  - IPC 通道 `zplayer-drive:auth:start` / `zplayer-drive:auth:poll` / `zplayer-drive:auth:cancel`

- [ ] **Step 1: 写失败测试**

在 `apps/desktop/src/platform/electron.test.ts` 的 `beforeEach` stub 里补三个方法（默认 `vi.fn`），并追加：

```ts
it('driveAuth 桥：扫码方法走具名桥，capability 按存在性探测', async () => {
  const api = window.electronAPI as any
  api.startQuarkLogin = vi.fn(async (input: any) => ({ ok: true, sessionId: 's1', qrContent: 'qr', expiresAt: 1 }))
  api.pollQuarkLogin = vi.fn(async () => ({ ok: true, status: 'waiting' }))
  api.cancelQuarkLogin = vi.fn(async () => ({ ok: true }))
  const platform = createElectronPlatform()

  expect(platform.capabilities.driveAuth).toBe(true)
  expect(await platform.driveAuth!.startQuarkLogin({ name: '主号' }))
    .toEqual({ ok: true, sessionId: 's1', qrContent: 'qr', expiresAt: 1 })
  expect(await platform.driveAuth!.pollQuarkLogin('s1')).toEqual({ ok: true, status: 'waiting' })
  expect(await platform.driveAuth!.cancelQuarkLogin('s1')).toEqual({ ok: true })
  expect(api.startQuarkLogin).toHaveBeenCalledWith({ name: '主号' })
  expect(api.pollQuarkLogin).toHaveBeenCalledWith('s1')
  expect(api.cancelQuarkLogin).toHaveBeenCalledWith('s1')
  expect(invoke).not.toHaveBeenCalled()
})

it('无 preload 扫码方法时 driveAuth capability 为 false', () => {
  vi.stubGlobal('window', {})
  expect(createElectronPlatform().capabilities.driveAuth).toBe(false)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter zplayer-desktop test -- src/platform/electron.test.ts`
Expected: FAIL — `platform.driveAuth` 为 undefined / 类型不存在。

- [ ] **Step 3: 改契约与适配器**

- `packages/desktop-ui/src/platform/types.ts`：按 spec §5.3 增加 `DesktopDriveAccountInfo`、`QuarkQrLoginStatus`、`DesktopDriveAuthBridge`；`DesktopPlatform` 加 `driveAuth?`；`DesktopCapabilities` 加 `driveAuth?`。
- `apps/desktop/src/platform/electron.ts`：`driveAuthPresent` 用 `typeof window.electronAPI?.startQuarkLogin === 'function'` 探测（包 try/catch，同 `bridgePresent`）；`capabilities.driveAuth = bridgePresent && driveAuthPresent`；返回对象用**条件展开**，方法不存在时不产出 `driveAuth` 对象（避免 UI 门控漏判后调到不存在的 preload 方法）：

```ts
...(driveAuthPresent ? {
  driveAuth: {
    startQuarkLogin: input => api().startQuarkLogin(input),
    pollQuarkLogin: sessionId => api().pollQuarkLogin(sessionId),
    cancelQuarkLogin: sessionId => api().cancelQuarkLogin(sessionId),
  },
} : {}),
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter zplayer-desktop test -- src/platform/electron.test.ts`
Expected: PASS。

- [ ] **Step 5: 接 preload / d.ts / main**

- `apps/desktop/electron/preload.cjs`：在 `registerDriveStream` 后追加：

```js
startQuarkLogin: (input) => ipcRenderer.invoke('zplayer-drive:auth:start', input),
pollQuarkLogin: (sessionId) => ipcRenderer.invoke('zplayer-drive:auth:poll', sessionId),
cancelQuarkLogin: (sessionId) => ipcRenderer.invoke('zplayer-drive:auth:cancel', sessionId),
```

- `apps/desktop/src/types/electron.d.ts`：声明三个方法（`startQuarkLogin(input: { name?: string, accountId?: string }): Promise<...>` 等）。
- `apps/desktop/electron/main.js`：
  - 顶部 import `createQuarkAuthService`。
  - `driveAccountStore` 之后创建服务：`createQuarkAuthService({ fetchImpl: fetch, saveAccount: input => driveAccountStore.save(input), canPersist: () => !!safeStorage?.isEncryptionAvailable?.() })`。
  - 注册三个 `ipcMain.handle`，统一 `try/catch → { ok: false, error: 中文 }`；其中 `poll` 的 catch 必须带 `terminal: true`（服务异常已无法恢复会话，UI 不能继续轮询）。
  - `will-quit` 里追加 `quarkAuthService.stop()`。
  - 通道前缀 `zplayer-drive:` 具名方法不经 legacy `invoke` 白名单。

- [ ] **Step 6: 语法 / 类型 / 边界校验**

Run: `node --check apps/desktop/electron/main.js && node --check apps/desktop/electron/preload.cjs && pnpm --filter @zplayer/desktop-ui typecheck && pnpm --filter zplayer-desktop typecheck && pnpm verify:desktop-platform`
Expected: 全部 exit 0，边界检查通过。

- [ ] **Step 7: 提交**

```bash
git add packages/desktop-ui/src/platform/types.ts apps/desktop/src/platform/electron.ts apps/desktop/src/platform/electron.test.ts apps/desktop/src/types/electron.d.ts apps/desktop/electron/preload.cjs apps/desktop/electron/main.js
git commit -m "feat(desktop): DesktopDriveAuthBridge 强类型桥 + 夸克扫码 IPC 接线"
```

---

### Task 4: DriveTab 扫码 UI

**Files:**
- Modify: `packages/desktop-ui/src/views/drive/DriveTab.vue`
- Modify: `packages/desktop-ui/src/views/drive/DriveTab.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `getDesktopPlatform().driveAuth`（可能为 undefined）
- Produces: 新增 DOM 钩子供测试与样式使用——`.dt-btn-qr`（扫码/重新扫码）、`.dt-qr-img`、`.dt-qr-status`、`.dt-qr-refresh`、`.dt-btn-rescan`。

- [ ] **Step 1: 写失败测试**

在 `DriveTab.test.ts` 的平台 fake 上追加 `driveAuth`（与 `drive` 同级，不是塞进 `drive`），`createFakePlatform` 传入 `driveAuth` 且 `capabilities.driveAuth: true`。再 mock `qrcode`（仓库现有用法是**具名导入** `import { toDataURL } from 'qrcode'`，mock 必须对应具名导出，不能给 `default`）：

```ts
vi.mock('qrcode', () => ({
  toDataURL: vi.fn(async () => 'data:image/png;base64,stub'),
}))

const driveAuth = {
  startQuarkLogin: vi.fn(),
  pollQuarkLogin: vi.fn(),
  cancelQuarkLogin: vi.fn(async () => ({ ok: true })),
}
```

`beforeEach` 里改成（`clearAllMocks` 不会清掉 `mockResolvedValue` 设的默认实现，扫码三个 fn 要显式 `mockReset`，避免上个用例的成功响应漏到下一个）：

```ts
driveAuth.startQuarkLogin.mockReset()
driveAuth.pollQuarkLogin.mockReset()
driveAuth.cancelQuarkLogin.mockReset().mockResolvedValue({ ok: true })
fake = createFakePlatform({
  drive,
  driveAuth,
  capabilities: { ...createFakePlatform().platform.capabilities, drive: true, driveAuth: true },
} as any)
```

在 `afterEach` 里追加 `vi.useRealTimers()`（保留原有 `resetDesktopPlatformForTest()`）。**不要用 `vi.useFakeTimers()` 全量伪装**——`@vue/test-utils` 的 `flushPromises` 依赖 `setImmediate`，Vitest 2 默认会把它一起伪掉，导致 `await flushPromises()` 永久挂起。只伪组件用到的 interval：

```ts
vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
```

```ts
it('扫码开始后显示二维码，poll confirmed 刷新账号并选中新账号', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const auth = fake.platform.driveAuth!
  ;(auth.startQuarkLogin as any).mockResolvedValueOnce({ ok: true, sessionId: 's1', qrContent: 'qr', expiresAt: Date.now() + 120_000 })
  ;(auth.pollQuarkLogin as any).mockResolvedValueOnce({ ok: true, status: 'confirmed', account: { id: 'a2', provider: 'quark', name: 'B' } })
  // 主进程保存后，确认后的第二次 listAccounts 必须能拉到新账号（否则 UI 无从显示 B）
  drive.listAccounts
    .mockResolvedValueOnce([{ id: 'a1', provider: 'quark', name: 'A', credential: 'c' }])
    .mockResolvedValueOnce([
      { id: 'a1', provider: 'quark', name: 'A', credential: 'c' },
      { id: 'a2', provider: 'quark', name: 'B', credential: 'c2' },
    ])
  const w = await mountTab()
  await w.find('.dt-btn-qr').trigger('click')
  await flushPromises()
  expect(w.find('.dt-qr-img').attributes('src')).toContain('data:image/png')
  await vi.advanceTimersByTime(2000)
  await flushPromises()
  expect(drive.listAccounts).toHaveBeenCalledTimes(2) // 首次挂载 + 确认后
  expect(w.text()).toContain('B')
})

it('重新扫码带 accountId 与原名称，confirmed 后账号数不变', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const auth = fake.platform.driveAuth!
  ;(auth.startQuarkLogin as any).mockResolvedValueOnce({ ok: true, sessionId: 's2', qrContent: 'qr2', expiresAt: Date.now() + 120_000 })
  ;(auth.pollQuarkLogin as any).mockResolvedValueOnce({ ok: true, status: 'confirmed', account: { id: 'a1', provider: 'quark', name: 'A' } })
  const w = await mountTab()
  await w.find('.dt-btn-rescan').trigger('click')
  await flushPromises()
  expect(auth.startQuarkLogin).toHaveBeenCalledWith({ accountId: 'a1', name: 'A' })
  await vi.advanceTimersByTime(2000)
  await flushPromises()
  expect(w.findAll('.dt-account')).toHaveLength(1)
})

it('poll 瞬时错误只提示并继续轮询', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const auth = fake.platform.driveAuth!
  ;(auth.startQuarkLogin as any).mockResolvedValueOnce({ ok: true, sessionId: 's3', qrContent: 'qr3', expiresAt: Date.now() + 120_000 })
  ;(auth.pollQuarkLogin as any).mockResolvedValueOnce({ ok: false, error: '网络波动' }).mockResolvedValueOnce({ ok: true, status: 'waiting' })
  const w = await mountTab()
  await w.find('.dt-btn-qr').trigger('click')
  await flushPromises()
  await vi.advanceTimersByTime(2000)
  await flushPromises()
  expect(w.text()).toContain('网络波动')
  await vi.advanceTimersByTime(2000)
  expect(auth.pollQuarkLogin).toHaveBeenCalledTimes(2)
})

it('poll terminal 错误停止轮询并显示错误', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const auth = fake.platform.driveAuth!
  ;(auth.startQuarkLogin as any).mockResolvedValueOnce({ ok: true, sessionId: 's5', qrContent: 'qr5', expiresAt: Date.now() + 120_000 })
  ;(auth.pollQuarkLogin as any).mockResolvedValueOnce({ ok: false, error: '保存账号失败（系统密钥链不可用）', terminal: true })
  const w = await mountTab()
  await w.find('.dt-btn-qr').trigger('click')
  await flushPromises()
  await vi.advanceTimersByTime(2000)
  await flushPromises()
  expect(w.text()).toContain('保存账号失败')
  await vi.advanceTimersByTime(2000)
  expect(auth.pollQuarkLogin).toHaveBeenCalledTimes(1) // terminal 后已停轮询
})

it('二维码过期后点刷新，复用原 rescan 目标重新 start', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const auth = fake.platform.driveAuth!
  ;(auth.startQuarkLogin as any).mockResolvedValue({ ok: true, sessionId: 's4', qrContent: 'qr4', expiresAt: Date.now() + 120_000 })
  ;(auth.pollQuarkLogin as any).mockResolvedValueOnce({ ok: true, status: 'expired' })
  const w = await mountTab()
  await w.find('.dt-btn-rescan').trigger('click') // 目标锁定 a1 / A
  await flushPromises()
  expect(auth.startQuarkLogin).toHaveBeenLastCalledWith({ accountId: 'a1', name: 'A' })
  await vi.advanceTimersByTime(2000)
  await flushPromises()
  expect(w.find('.dt-qr-refresh').exists()).toBe(true)
  await w.find('.dt-qr-refresh').trigger('click')
  await flushPromises()
  expect(auth.startQuarkLogin).toHaveBeenCalledTimes(2)
  // 刷新不能丢掉原账号目标，否则会变成“新增账号”而不是“替换”
  expect(auth.startQuarkLogin).toHaveBeenLastCalledWith({ accountId: 'a1', name: 'A' })
})

it('start 失败显示错误，可切到 Cookie 表单兜底', async () => {
  const auth = fake.platform.driveAuth!
  ;(auth.startQuarkLogin as any).mockResolvedValueOnce({ ok: false, error: '系统密钥链不可用' })
  const w = await mountTab()
  await w.find('.dt-btn-qr').trigger('click')
  await flushPromises()
  expect(w.text()).toContain('系统密钥链不可用')
  expect(w.find('.dt-qr-img').exists()).toBe(false)
  // 扫码模式不展示 Cookie 输入框；失败后由用户显式切换
  expect(w.find('.dt-textarea').exists()).toBe(false)
  await w.find('.dt-btn-cookie').trigger('click')
  await flushPromises()
  expect(w.find('.dt-textarea').exists()).toBe(true)
})

it('没有 driveAuth 能力时不显示扫码入口', async () => {
  const noAuth = createFakePlatform({
    drive,
    capabilities: { ...fake.platform.capabilities, drive: true, driveAuth: false },
  } as any)
  setDesktopPlatform(noAuth.platform)
  const w = await mountTab()
  expect(w.find('.dt-btn-qr').exists()).toBe(false)
  expect(w.find('.dt-textarea').exists()).toBe(true)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui test -- views/drive/DriveTab.test.ts`
Expected: FAIL — 找不到 `.dt-btn-qr` / `driveAuth` 未定义。

- [ ] **Step 3: 实现 `DriveTab.vue`**

按 spec §5.4 实现：

- 导入改为 `import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'` + `import { toDataURL } from 'qrcode'`。`nextTick` 不需要就别加。
- 新增 refs：`addMode: 'qr' | 'cookie'`（`driveAuth` 存在时默认 `'qr'`，否则 `'cookie'`）、`qrState`（`'idle' | 'starting' | 'waiting' | 'error' | 'expired' | 'confirmed'`）、`qrSessionId`、`qrDataUrl`、`qrExpiresAt`、`qrCountdown`、`qrPollTimer`、`qrPolling`、`qrTarget: { id: string, name: string } | null`。
- `startQrLogin(target?: { id: string, name: string })`：
  - 先清掉可能残留的两个定时器并复位 `qrDataUrl`/`hint`；`const auth = driveAuthBridge; if (!auth) return`
  - 记下目标：有 `target` → `qrTarget.value = target`；无 → `qrTarget.value = null`（新账号）。刷新按钮必须复用 `qrTarget.value`，不能丢账号 id，否则“替换过期凭据”会退化成“新增账号”。
  - `qrState='starting'` → `auth.startQuarkLogin(target ? { accountId: target.id, name: target.name } : { name: form.name.trim() || '夸克账号' })`
  - `ok:false` → `hint = error`、`qrState='error'`；成功 → `await toDataURL(qrContent)`（失败也进 error）、`qrState='waiting'`、启动 2s poll interval + 1s 倒计时 interval。
- 另起 1s `setInterval` 更新 `qrCountdown = max(0, ceil((qrExpiresAt - Date.now())/1000))`；到 0 清两个定时器、`qrState='expired'`（不依赖下一次 poll 才发现过期）。
- `pollQrOnce()`：`polling` 哨兵；`confirmed` → 清两个定时器、`refreshAccounts()`，新增时 `selectAccount(account.id)`，替换时保持 `activeId`；`expired` → 清两个定时器、`qrState='expired'`；`ok:false && terminal` → 清两个定时器、`qrState='error'`、`hint=error`；`ok:false && !terminal` → 只设置 `hint`，**不清定时器**。
- `cancelQr()`：清两个定时器、`cancelQuarkLogin(sessionId)`（try/catch，失败不阻塞复位）、复位。
- `onUnmounted` / `watch(activeId)` 切账号时 `cancelQr()`；两者都先判 `qrSessionId` 存在（初次挂载设置 activeId 不应调 `cancelQuarkLogin('')`）。扫码等待中账号切换按钮与模式切换按钮 `disabled`，避免中途取消。
- 模板：账号面板顶部加分段按钮（`.dt-btn-qr`、`.dt-btn-cookie`）；扫码模式下显示 `.dt-qr-img`、`.dt-qr-status`、过期时的 `.dt-qr-refresh`；已选中账号旁加 `.dt-btn-rescan`（`startQrLogin({ id: active.id, name: active.name })`）；名称输入在扫码等待中 `disabled`。
- 能力门控：`const driveAuthBridge = platform.capabilities.driveAuth ? platform.driveAuth : undefined`，为 undefined 时只渲染 Cookie 表单（不能只看 `platform.driveAuth`——Tauri 壳可能带着对象但 capability 为 false，测试也按 capability 门控）；`start` 失败停留在扫码模式但显示错误，用户点 `.dt-btn-cookie` 切到 Cookie 表单兜底。
- 样式加 `.dt-qr-*`，沿用 `var(--border)` / `var(--bg-surface)` / accent。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui test -- views/drive/DriveTab.test.ts views/drive/useDriveBrowser.test.ts`
Expected: PASS。

- [ ] **Step 5: 类型校验**

Run: `pnpm --filter @zplayer/desktop-ui typecheck`
Expected: exit 0。

- [ ] **Step 6: 提交**

```bash
git add packages/desktop-ui/src/views/drive/DriveTab.vue packages/desktop-ui/src/views/drive/DriveTab.test.ts
git commit -m "feat(desktop-ui): DriveTab 夸克扫码登录面板（轮询/过期刷新/重新扫码/降级）"
```

---

### Task 5: 文档收尾与全量回归

**Files:**
- Modify: `docs/adr/0007-drive-native-provider.md`
- Modify: `GLOSSARY.md`（仅当实现引入了“扫码会话”术语需要登记）

- [ ] **Step 1: 更新 ADR 状态**

在 `docs/adr/0007-drive-native-provider.md` 的“待办”里把“扫码登录”标记为已完成，并补一句实现位置：`apps/desktop/electron/quark-auth-service.js` + `DesktopDriveAuthBridge`；注明仍保留粘贴 Cookie 兜底。

- [ ] **Step 2: 全量回归**

Run:
```bash
pnpm --filter zplayer-desktop test
pnpm --filter @zplayer/desktop-ui test
pnpm --filter zplayer-desktop check:electron
pnpm --filter zplayer-desktop typecheck
pnpm --filter @zplayer/desktop-ui typecheck
pnpm verify:desktop-platform
```
Expected: 全部 PASS / exit 0；边界检查 `Desktop platform boundary OK`。

- [ ] **Step 3: 真机扫码验证（需用户配合，不能自动化）**

Run: `pnpm dev:desktop`

逐项确认 spec §7.3 的 10 条，重点：
1. 扫码成功 → 账号出现在列表 → 浏览/搜索/播放 mp4。
2. Cookie 过期后点「重新扫码」→ 同一账号 id/名称不变，播放恢复。
3. 扫码不确认放置 2 分钟 → 过期提示 → 刷新 → 再扫成功。
4. 关闭面板 / 切账号 → 轮询停止；主进程会话取消。
5. 重启应用账号仍在（`userData/drive-accounts.json` 为 `enc:` 前缀）。

- [ ] **Step 4: 提交**

```bash
git add docs/adr/0007-drive-native-provider.md GLOSSARY.md
git commit -m "docs(drive): 夸克扫码登录落地说明与 ADR 状态更新"
```

---

## 实施顺序与依赖

- Task 1 → Task 2 → Task 3 → Task 4 → Task 5，严格串行；Task 2 依赖 Task 1 的协议导出，Task 3 依赖 Task 2 的服务接口，Task 4 依赖 Task 3 的桥类型。
- 每个 Task 结束都必须是可独立测试的绿状态；Task 1/2 不接线 UI，Task 3 不接 UI，Task 4 只消费桥。
</content>
