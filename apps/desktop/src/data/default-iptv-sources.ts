import type { IptvSource } from '@/types/iptv'

/**
 * 内置默认直播源（2026-08-09 逐条实测：zbds 446 频道中 362 个切片可下载；
 * best-fan 为央视多线路备用源，实测抽样 29/30 可播）。
 *
 * 启动时 sources 为空自动导入；源管理弹窗可点「恢复默认源」按 id 去重补回。
 * id 固定为 builtin_ 前缀，避免与用户自建源（iptv_ 前缀）冲突。
 */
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
