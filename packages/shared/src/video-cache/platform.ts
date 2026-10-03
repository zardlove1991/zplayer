// video-cache 平台注入点 —— 照 core/http.ts setPlatformHttp 先例（C11 commit 1 定形）。
// commit 1 只有 fsIo 的 cacheRoot/readDiskInfo 两缝（store 与 paths.cacheRoot 消费）；
// commit 2 扩展 downloadBinary/cancelDownload/fileExists/listDir/文本 IO/scanMetas 等机制缝。
// 端侧在 renderer 入口模块顶层注册（desktop src/main.js / mobile src/main.ts，与
// setPlatformHttp 同位）——早于任何 store/queue 使用。未注册即抛语义化错误：
// 缓存路径派生是数据兼容红线，宁可不启动也不允许静默落错根目录。

export interface VideoCacheFsIo {
  /** 缓存根逻辑目录名：desktop 'zplayer-cache' / mobile '_doc/zplayer/下载'（原值，勿改）。 */
  cacheRoot(): string
  /** 磁盘容量（bytes）。探测失败返回 { total: 0, free: 0 }（语义与两端 disk.ts 一致）。 */
  readDiskInfo(): Promise<{ total: number, free: number }>
}

export interface VideoCachePlatform {
  fsIo: VideoCacheFsIo
}

let platform: VideoCachePlatform | null = null

export function setVideoCachePlatform(p: VideoCachePlatform): void {
  platform = p
}

export function getVideoCachePlatform(): VideoCachePlatform {
  if (!platform) {
    throw new Error('video-cache 平台未注册：请在应用入口 setVideoCachePlatform(...)（照 setPlatformHttp 同位）')
  }
  return platform
}

/** 测试辅助：清掉注册（纯 Node 单测隔离用）。生产代码勿调。 */
export function resetVideoCachePlatformForTests(): void {
  platform = null
}
