// vitest setup（C11）：video-cache 的 cacheRoot 经平台注入后，纯 Node 测试环境需要
// 注册 mobile 契约桩（'_doc/zplayer/下载'）才能派生路径。真实注册在 src/main.ts。
import { setVideoCachePlatform } from '@zplayer/shared/video-cache'

setVideoCachePlatform({
  fsIo: {
    cacheRoot: () => '_doc/zplayer/下载',
    readDiskInfo: async () => ({ total: 0, free: 0 }),
  },
})
