// 桌面端 video-cache 平台 adapter —— C11 commit 1：只接 cacheRoot/readDiskInfo 两缝。
// cacheRoot 原值 'zplayer-cache'（数据兼容红线：主进程按此拼 userData 绝对路径，勿改）。
// readDiskInfo 复用现有 disk.ts（statfs IPC + 兜底）。机制缝（downloadBinary 等）commit 2 扩展。
import type { VideoCachePlatform } from '@zplayer/shared/video-cache'
import { readDiskInfo } from './disk'

export const videoCachePlatform: VideoCachePlatform = {
  fsIo: {
    cacheRoot: () => 'zplayer-cache',
    readDiskInfo,
  },
}
