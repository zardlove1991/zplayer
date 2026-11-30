// 极简变体的 AppPlatformConfig（spec §5.7）：只注入视频链路必需的钩子。
// 刻意保持轻量——只 import 类型 + proxyResourceUrl / buildStreamProxyUrl，
// 不拖 .vue / store，保证该模块能在 node 测试环境直接跑。
import type { AppPlatformConfig } from '@zplayer/app-core/platform/context'
import type { DesktopPlatform } from '../platform/types'
import { proxyResourceUrl } from '../api/http'
import { buildStreamProxyUrl } from '../platform/media-bridge'

/** 极简路由跳转入口（由 bootstrap 注入 router.push，避免本模块依赖 vue-router 实例）。 */
type PushLocation = (location: { path: string, query?: Record<string, string> }) => void

export function minimalAppPlatformConfig(
  platform: DesktopPlatform,
  push: PushLocation,
): AppPlatformConfig {
  return {
    // 极简设置页走自有侧栏，首页空态不再渲染 TVBox/聚合插件次级卡
    settingsNavigation: false,
    sourceEmptyAction: { label: '导入源文件', target: '/settings?section=content-sources' },
    // 可选能力全关：缓存 / 磁力 / 投屏 / 识图 / 本地脚本 / 聚合插件 / 搜索发现
    features: {
      cache: false,
      torrent: false,
      cast: false,
      identify: false,
      localTvbox: false,
      aggregatePlugin: false,
      discover: false,
    },
    // 顶栏承载页面导航（返回 + 面包屑）
    topBarNavigation: true,
    imageUrl: proxyResourceUrl,
    // Tauri（forceNetworkBridge）必需：媒体清单/分片改走 Rust 流式代取桥
    mediaStreamUrl: platform.capabilities.forceNetworkBridge ? buildStreamProxyUrl : undefined,
    // 详情页跳播放器：desktop Player 只吃当前线路 urls+flag，从共享页全线路 routes 降解
    goPlayer: ({ base, playFlags, playUrls, activeFlagIndex }) => {
      const flag = playFlags[activeFlagIndex] || ''
      push({
        path: '/player',
        query: {
          ...base,
          flag: encodeURIComponent(flag),
          urls: encodeURIComponent(JSON.stringify(playUrls[activeFlagIndex] || [])),
        },
      })
    },
    detailCommentsInfiniteScroll: true,
    watchedEpisodeBadge: true,
    // 不注入 hero/categoryNav → 无豆瓣请求，分类回退共享 TabBar
    home: { variant: 'redesign' },
    // 刻意不注入：syncAfterMutation / videoCache / poster / cardTilt / cardShare /
    // livePlayer / liveSpeedTest / liveHealthPopover
  }
}
