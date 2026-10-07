// vitest setup（C11）：video-cache 的 cacheRoot 经平台注入后，纯 Node 测试环境需要
// 注册 mobile 契约桩（'_doc/zplayer/下载'）才能派生路径。真实注册在 src/main.ts。
// commit 2 扩机制缝后桩补齐全缝（APP 分支行为测试各自桩 plus 全局，这里给空实现）。
import { setVideoCachePlatform } from '@zplayer/shared/video-cache'

setVideoCachePlatform({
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
