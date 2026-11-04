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
