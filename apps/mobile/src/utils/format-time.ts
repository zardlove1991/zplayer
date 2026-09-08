// apps/mobile/src/utils/format-time.ts
// Shim: format-time 已搬到 @zplayer/shared/core（monorepo Task 6）。3 个 music 页面
// （music-player / music-mine/MineSongItem / music-collection，Phase 2 才搬）仍 import
// @/utils/format-time，通过此 shim 委托到 shared/core。
//
// 只 re-export format-time 的 3 个 public（formatDuration/formatTime/formatDateTime），不用 export *：
// export * 会带出 shared/core/http.ts 的 proxyUrl/http 等，跟 mobile @/api/http 同名冲突
// （unplugin-auto-import Duplicated imports 警告，同 Task 4 Gap 12 模式）。
// Phase 2 搬 music 页面后删此文件。
export { formatDateTime, formatDuration, formatTime } from '@zplayer/shared/core'
