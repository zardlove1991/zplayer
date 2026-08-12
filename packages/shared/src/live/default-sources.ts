// packages/shared/src/live/default-sources.ts
// 内置默认直播源（2026-08-09 逐条实测：zbds 446 频道中 362 个切片可下载；
// best-fan 为央视多线路备用源，实测抽样 29/30 可播）。
//
// 空壳模式（__INCLUDE_DEFAULT_SOURCES__ = false）下 App 不直接内置这些源，
// 由聚合插件（packages/aggregate-plugin）打包为 sources.live 分发，按 id 去重导入。
// id 固定为 builtin_ 前缀，避免与用户自建源（iptv_ 前缀）冲突。

import type { IptvSource } from './types'

export const DEFAULT_IPTV_SOURCES: IptvSource[] = [
  {
    id: 'builtin_zbds',
    name: 'zbds 公网直播（含节目单）',
    url: 'https://live.zbds.top/tv/iptv4.m3u',
    type: 'remote',
    enabled: true,
  },
  {
    id: 'builtin_bestfan',
    name: 'best-fan 央视备用（多线路）',
    url: 'https://ghproxy.net/https://raw.githubusercontent.com/best-fan/iptv-sources/master/cn_cctv.m3u8',
    type: 'remote',
    enabled: true,
  },
]