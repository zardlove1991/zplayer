// 测试专用 fake DesktopPlatform（不进 src / 不进生产导出面）。
// 用法：beforeEach 里 setDesktopPlatform(createFakePlatform().platform)，afterEach 里 resetDesktopPlatformForTest()。
// 桥语义对齐 apps/desktop/src/platform/electron.ts 的 Electron 适配器；record 型 legacy 桥可手动 emit 主进程事件。
import { vi } from 'vitest'
import type { DesktopEventChannel, DesktopInvokeChannel, DesktopPlatform, UpdatePayload } from '@/platform/types'

export interface FakePlatform {
  platform: DesktopPlatform
  /** legacy 桥记录面：invokeLog 断言调用、respond 注册返回值、emit 模拟主进程推送 */
  legacy: {
    invokeLog: Array<{ channel: string, data: unknown }>
    respond(channel: string, handler: (data: unknown) => unknown): void
    emit(channel: string, payload?: unknown): void
  }
  /** 派发 updater 事件（模拟主进程 update:* 推送） */
  emitUpdaterEvent(payload: UpdatePayload): void
}

export function createFakePlatform(overrides: Partial<DesktopPlatform> = {}): FakePlatform {
  const invokeLog: Array<{ channel: string, data: unknown }> = []
  const responders = new Map<string, (data: unknown) => unknown>()
  const legacyHandlers = new Map<string, Set<(payload: any) => void>>()
  const updaterListeners = new Set<(payload: UpdatePayload) => void>()

  const legacy = {
    invokeLog,
    respond(channel: string, handler: (data: unknown) => unknown) { responders.set(channel, handler) },
    emit(channel: string, payload?: unknown) {
      legacyHandlers.get(channel)?.forEach((cb) => { cb(payload) })
    },
  }

  const platform: DesktopPlatform = {
    capabilities: {
      settingsNavigation: true,
      videoCache: true,
      localNovel: true,
      updater: true,
      globalShortcuts: true,
      legacyServices: true,
      multiWindow: true,
    },
    network: {
      request: vi.fn(async () => ({ statusCode: 200, data: '' })),
      getDohConfig: vi.fn(async () => undefined),
      setDohConfig: vi.fn(async () => ({ ok: true })),
      speedTest: vi.fn(async () => ({ ok: true, latency: 42 })),
      probeFetch: vi.fn(async () => ({ status: 200, bodyText: '', contentType: undefined, finalUrl: '', bytesRead: 0, elapsedMs: 0 })),
    },
    window: {
      minimize: vi.fn(),
      maximize: vi.fn(),
      close: vi.fn(),
      isMaximized: vi.fn(async () => false),
      onMaximizedChange: vi.fn(() => () => {}),
    },
    novel: {
      pickFile: vi.fn(async () => null),
      readText: vi.fn(async () => ''),
      saveText: vi.fn(async () => {}),
      deleteText: vi.fn(async () => {}),
    },
    boot: { done: vi.fn(async () => {}) },
    stream: {
      streamFetch: vi.fn(() => ({ abort: vi.fn() })),
    },
    updater: {
      status: vi.fn(async () => ({})),
      check: vi.fn(async () => ({})),
      download: vi.fn(async () => ({})),
      cancel: vi.fn(async () => ({})),
      install: vi.fn(async () => {}),
      onEvent: (cb) => {
        updaterListeners.add(cb)
        return () => updaterListeners.delete(cb)
      },
    },
    shortcuts: {
      get: vi.fn(async () => ({ config: {}, status: {} })),
      set: vi.fn(async () => ({ ok: true })),
    },
    credentialStore: {
      get: vi.fn(async () => undefined),
      set: vi.fn(async () => {}),
    },
    // videoCache 形状见 test-setup.ts 的 setVideoCachePlatform 桩（同款空实现）
    videoCache: {
      fsIo: {
        cacheRoot: () => 'zplayer-cache',
        readDiskInfo: async () => ({ total: 0, free: 0 }),
        ensureDir: async () => {},
        writeTextFile: async () => {},
        readTextFile: async () => null,
        fileExists: async () => false,
        listDir: async () => [],
        removeDirRecursively: async () => {},
        downloadBinary: async () => 0,
        cancelDownload: async () => {},
        scanMetas: async () => [],
      },
      httpIo: {
        fetchText: async () => ({ statusCode: 200, data: '' }),
        headContentType: async () => undefined,
      },
      networkIo: { getCurrentNetworkType: async () => 'wifi' },
      ui: { confirmMeteredDownload: async () => true },
      isSupported: () => true,
      legacyCacheDirs: () => [],
    },
    legacy: {
      async invoke<T>(channel: DesktopInvokeChannel, data?: unknown): Promise<T> {
        invokeLog.push({ channel, data })
        const handler = responders.get(channel)
        return (handler ? await handler(data) : {}) as T
      },
      on(channel, cb) {
        if (!legacyHandlers.has(channel)) legacyHandlers.set(channel, new Set())
        legacyHandlers.get(channel)!.add(cb)
        return () => { legacyHandlers.get(channel)?.delete(cb) }
      },
    },
  }

  Object.assign(platform, overrides)

  return {
    platform,
    legacy,
    emitUpdaterEvent(payload) {
      updaterListeners.forEach((cb) => { cb(payload) })
    },
  }
}
