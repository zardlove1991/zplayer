// apps/mobile/src/utils/wbi-sign.ts
// Shim: wbi-sign 已搬到 @zplayer/shared/core（monorepo Task 4）。mobile bilibili adapter
// （视频 Task 6 搬 / 音乐 Phase 2 搬）仍 import @/utils/wbi-sign，通过此 shim 委托到 shared/core。
//
// 只 re-export wbi-sign 的 4 个 public（BILI_HEADERS/wbiSign/getWbiKeys/signedGet），不用 export *：
// export * 会带出 shared/core/http.ts 的 proxyUrl/http/useHttpClient/proxyResourceUrl，跟 mobile @/api/http
// 同名冲突（unplugin-auto-import 扫 src/utils + src/api，Duplicated imports 警告，Task 4 Gap 12）。
// Phase 2 搬音乐 bilibili 后删此文件。
export { BILI_HEADERS, wbiSign, getWbiKeys, signedGet } from '@zplayer/shared/core'
