import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElectronPlatform } from './electron'

const invoke = vi.fn()
const on = vi.fn(() => vi.fn())

beforeEach(() => {
  invoke.mockReset(); on.mockClear()
  vi.stubGlobal('window', { electronAPI: {
    invoke, on,
    minimizeWindow: vi.fn(), maximizeWindow: vi.fn(), closeWindow: vi.fn(),
    isMaximized: vi.fn(async () => false), onMaximizedChange: vi.fn(() => vi.fn()),
    bootDone: vi.fn(async () => undefined),
    streamFetch: vi.fn(() => vi.fn()),
    onShareResolve: vi.fn(() => vi.fn()),
    onTvPairingEvent: vi.fn(() => vi.fn()),
    listDriveAccounts: vi.fn(async () => []),
    saveDriveAccount: vi.fn(async () => ({ ok: true })),
    removeDriveAccount: vi.fn(async () => ({ ok: true })),
    registerDriveStream: vi.fn(async () => ({ ok: false, error: 'stub' })),
  } })
})

afterEach(() => vi.unstubAllGlobals())

it('网络请求保持原通道与 payload', async () => {
  invoke.mockResolvedValue({ data: 'ok', statusCode: 200 })
  const platform = createElectronPlatform()
  await platform.network.request({ url: 'https://example.com', method: 'GET', timeout: 6000 })
  expect(invoke).toHaveBeenCalledWith('zplayer:fetch', expect.objectContaining({ url: 'https://example.com', timeout: 6000 }))
})

it('legacy 事件返回真实解绑函数', () => {
  const off = vi.fn(); on.mockReturnValue(off)
  const platform = createElectronPlatform()
  const unsubscribe = platform.legacy.on('boss-key:toggle', () => {})
  unsubscribe()
  expect(off).toHaveBeenCalledOnce()
})

it('具名桥路由：share resolve-request 与 tv-pairing:event 不进通用 on', () => {
  const platform = createElectronPlatform()
  const api = window.electronAPI
  platform.legacy.on('zplayer:share:resolve-request', () => {})
  expect(api.onShareResolve).toHaveBeenCalledOnce()
  expect(api.on).not.toHaveBeenCalledWith('zplayer:share:resolve-request', expect.anything())
  platform.legacy.on('tv-pairing:event', () => {})
  expect(api.onTvPairingEvent).toHaveBeenCalledOnce()
  expect(api.on).not.toHaveBeenCalledWith('tv-pairing:event', expect.anything())
  // 其余通道照常走通用 on
  platform.legacy.on('boss-key:toggle', () => {})
  expect(api.on).toHaveBeenCalledWith('boss-key:toggle', expect.anything())
})

it('capabilities 按 preload 桥存在性探测（审核 R3：降级分支可达性）', () => {
  const platform = createElectronPlatform()
  expect(platform.capabilities.legacyServices).toBe(true)
  vi.stubGlobal('window', {})
  const browserPlatform = createElectronPlatform()
  expect(browserPlatform.capabilities.legacyServices).toBe(false)
  expect(browserPlatform.capabilities.drive).toBe(false)
})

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
  expect(api.listDriveAccounts).toHaveBeenCalledOnce()
  expect(api.saveDriveAccount).toHaveBeenCalledWith(account)
  expect(api.removeDriveAccount).toHaveBeenCalledWith('quark-1')
  expect(api.registerDriveStream).toHaveBeenCalledWith({ accountId: 'quark-1', url: 'https://cdn/v.mp4', headers: { Cookie: 'c' } })
  // 新功能不得走 legacy 通用 invoke
  expect(invoke).not.toHaveBeenCalled()
})

it('toNetworkPlatformError：cancelled 不可重试、network 可重试', async () => {
  invoke.mockRejectedValue(new Error('user cancelled'))
  const platform = createElectronPlatform()
  await expect(platform.network.request({ url: 'https://x' })).rejects.toMatchObject({ code: 'cancelled', retryable: false })
  invoke.mockRejectedValue(new Error('Request timeout'))
  await expect(platform.network.request({ url: 'https://x' })).rejects.toMatchObject({ code: 'network', retryable: true })
})

it('stream 桥把 preload stop() 包装成 { abort() }，boot 桥映射 bootDone', () => {
  const stop = vi.fn()
  ;(window.electronAPI.streamFetch as any).mockReturnValue(stop)
  const platform = createElectronPlatform()
  const handle = platform.stream.streamFetch(
    { url: 'u', method: 'POST', headers: {}, body: '', timeout: 1 },
    { onChunk: () => {}, onDone: () => {}, onError: () => {} },
  )
  handle.abort()
  expect(stop).toHaveBeenCalledOnce()
  platform.boot.done()
  expect(window.electronAPI.bootDone).toHaveBeenCalledOnce()
})

it('credentialStore 通道映射：webdav/github get 无 payload、set 直传配置（审核 R1-P2 回归锁）', async () => {
  invoke.mockResolvedValue({ url: 'https://dav.x', token: 't' })
  const platform = createElectronPlatform()
  await platform.credentialStore.get('webdav')
  expect(invoke).toHaveBeenLastCalledWith('zplayer:webdav-config:get')
  await platform.credentialStore.get('github')
  expect(invoke).toHaveBeenLastCalledWith('zplayer:github-config:get')
  await platform.credentialStore.set('webdav', { url: 'https://dav.x', username: 'u', password: 'p' })
  expect(invoke).toHaveBeenLastCalledWith('zplayer:webdav-config:set', { url: 'https://dav.x', username: 'u', password: 'p' })
  await platform.credentialStore.set('github', { token: 't' })
  expect(invoke).toHaveBeenLastCalledWith('zplayer:github-config:set', { token: 't' })
})
