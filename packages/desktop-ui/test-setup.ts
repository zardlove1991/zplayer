// vitest setup：pinia persist 在 store 创建时引用全局 localStorage，
// Node 测试环境没有，这里在测试运行前垫一个内存实现。
const mem = new Map<string, string>()
;(globalThis as any).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => mem.set(k, String(v)),
  removeItem: (k: string) => mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size },
}

// video-cache 平台缝（C11）：纯 Node 测试环境注册 desktop 契约桩。
// 真实注册在 src/main.js（renderer 入口）；这里只服务测试里的路径派生/磁盘值。
// commit 2 扩机制缝后桩补齐全缝（机制 IO 测试各自 mock fsIo，这里给空实现）。
import { setVideoCachePlatform } from '@zplayer/shared/video-cache'
setVideoCachePlatform({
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
  networkIo: {
    getCurrentNetworkType: async () => 'wifi',
  },
  ui: {
    confirmMeteredDownload: async () => true,
  },
  isSupported: () => true,
  legacyCacheDirs: () => [],
})

// Node 没有 navigator / MediaMetadata —— useAudioPlayer 的 Media Session 调用要 stub。
if (typeof (globalThis as any).navigator === 'undefined') {
  class FakeMediaMetadata {
    title = ''
    artist = ''
    album = ''
    artwork: any[] = []
    constructor(init: any = {}) { Object.assign(this, init) }
  }
  ;(globalThis as any).MediaMetadata = FakeMediaMetadata
  ;(globalThis as any).navigator = {
    mediaSession: {
      metadata: null,
      playbackState: 'none',
      setActionHandler: () => {},
      setPositionState: () => {},
    },
  }
}
