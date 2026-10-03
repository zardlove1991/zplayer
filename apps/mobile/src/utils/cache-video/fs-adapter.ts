// 移动端 video-cache 平台 adapter —— C11 commit 1：只接 cacheRoot/readDiskInfo 两缝。
// cacheRoot 原值 '_doc/zplayer/下载'（plus.io 沙盒，老用户缓存目录名，数据兼容红线勿改）。
// readDiskInfo 复用现有 disk.ts（StatFs + getMetadata 兜底）。
// downloadBinary 等机制缝 commit 2 才接（mobile queue 仍走端侧老路径，本期零行为变化）。
import type { VideoCachePlatform } from '@zplayer/shared/video-cache'
import { readDiskInfo } from './disk'

export const videoCachePlatform: VideoCachePlatform = {
  fsIo: {
    cacheRoot: () => '_doc/zplayer/下载',
    readDiskInfo,
  },
}
