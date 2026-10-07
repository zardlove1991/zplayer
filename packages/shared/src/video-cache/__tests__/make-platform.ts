import { vi } from 'vitest'
import type { VideoCachePlatform } from '../platform'

/**
 * 测试桩工厂：构造满足 VideoCachePlatform 全缝的最小桩。
 * paths 只消费 fsIo.cacheRoot；机制/编排测试用 overrides 替换要观测的缝。
 */
export function makeTestPlatform(
  overrides: {
    fsIo?: Partial<VideoCachePlatform['fsIo']>
    httpIo?: Partial<VideoCachePlatform['httpIo']>
    networkIo?: Partial<VideoCachePlatform['networkIo']>
    ui?: Partial<VideoCachePlatform['ui']>
    isSupported?: () => boolean
    legacyCacheDirs?: () => string[]
  } = {},
): VideoCachePlatform {
  return {
    fsIo: {
      cacheRoot: () => '_doc/zplayer/下载',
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
      ...overrides.fsIo,
    },
    httpIo: {
      fetchText: async () => ({ statusCode: 200, data: '' }),
      headContentType: async () => undefined,
      ...overrides.httpIo,
    },
    networkIo: {
      getCurrentNetworkType: async () => 'wifi',
      ...overrides.networkIo,
    },
    ui: {
      confirmMeteredDownload: async () => true,
      ...overrides.ui,
    },
    isSupported: overrides.isSupported ?? (() => true),
    legacyCacheDirs: overrides.legacyCacheDirs ?? (() => []),
  }
}

/** 空的 fsIo spy 组（queue 等需要观测调用面的测试用）。 */
export function spyFsIo() {
  return {
    ensureDir: vi.fn(async () => {}),
    writeTextFile: vi.fn(async () => {}),
    readTextFile: vi.fn(async () => null),
    fileExists: vi.fn(async () => false),
    listDir: vi.fn(async () => [] as string[]),
    removeDirRecursively: vi.fn(async () => {}),
    downloadBinary: vi.fn(async () => 100),
    cancelDownload: vi.fn(async () => {}),
    scanMetas: vi.fn(async () => []),
  }
}
