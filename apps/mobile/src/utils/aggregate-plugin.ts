// apps/mobile/src/utils/aggregate-plugin.ts
// 移动端聚合插件加载器薄壳：公共逻辑在 @zplayer/shared/aggregate-plugin，
// 这里只注入移动端 WebDAV 文本下载（uni.request + H5 /__proxy/ 代理）。
// 插件格式见私有仓库 zplayer-plugin 的 src/index.ts（platform: 'zplayer-aggregate'）。

import { getWebDAVText } from '@/utils/webdav'
import {
  createAggregatePluginAutoRefresher,
  loadAggregatePlugin as sharedLoadAggregatePlugin,
  loadAggregatePluginFromWebDAV as sharedLoadAggregatePluginFromWebDAV,
  setAggregateLiveImporter,
} from '@zplayer/shared/aggregate-plugin'
import type { WebDAVConfig } from '@zplayer/shared/core'
import { useIptvStore } from '@zplayer/shared/live'

export {
  AGGREGATE_PLUGIN_PLATFORM,
  DEFAULT_AGGREGATE_FILENAME,
  parseAggregatePlugin,
  applyAggregatePlugin,
  setAggregateLiveImporter,
  createAggregatePluginAutoRefresher,
} from '@zplayer/shared/aggregate-plugin'
export type {
  AggregatePluginManifest,
  AggregatePluginStats,
  AggregatePluginLoadResult,
} from '@zplayer/shared/aggregate-plugin'

/** 直播源导入回调：聚合插件 sources.live 按 id 去重写入本端 IPTV store（与 setPlatformHttp 同模式，模块顶层注入）。 */
setAggregateLiveImporter((sources) => useIptvStore().importSources(sources))

/** 从 WebDAV 拉取聚合插件并分发（移动端 getWebDAVText 已注入）。 */
export function loadAggregatePlugin(
  config: WebDAVConfig,
  filename?: string,
): ReturnType<typeof sharedLoadAggregatePlugin> {
  return sharedLoadAggregatePlugin(getWebDAVText, config, filename)
}

/** 按当前设置（WebDAV 配置 + 聚合插件设置）拉取并导入，供页面/启动钩子调用。 */
export function loadAggregatePluginFromWebDAV(): ReturnType<typeof sharedLoadAggregatePluginFromWebDAV> {
  return sharedLoadAggregatePluginFromWebDAV(getWebDAVText)
}
