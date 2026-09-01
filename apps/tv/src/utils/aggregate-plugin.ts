import {
  createAggregatePluginAutoRefresher,
  loadAggregatePlugin as sharedLoadAggregatePlugin,
  loadAggregatePluginFromWebDAV as sharedLoadAggregatePluginFromWebDAV,
  setAggregateLiveImporter,
} from '@zplayer/shared/aggregate-plugin'
import type { WebDAVConfig } from '@zplayer/shared/core'
import { useIptvStore } from '@zplayer/shared/live'
import { getWebDAVText } from './webdav'

export {
  AGGREGATE_PLUGIN_PLATFORM,
  DEFAULT_AGGREGATE_FILENAME,
  applyAggregatePlugin,
  parseAggregatePlugin,
  setAggregateLiveImporter,
} from '@zplayer/shared/aggregate-plugin'
export type {
  AggregatePluginManifest,
  AggregatePluginStats,
  AggregatePluginLoadResult,
} from '@zplayer/shared/aggregate-plugin'

setAggregateLiveImporter(sources => useIptvStore().importSources(sources))

export function loadAggregatePlugin(
  config: WebDAVConfig,
  filename?: string,
): ReturnType<typeof sharedLoadAggregatePlugin> {
  return sharedLoadAggregatePlugin(getWebDAVText, config, filename)
}

export function loadAggregatePluginFromWebDAV(): ReturnType<typeof sharedLoadAggregatePluginFromWebDAV> {
  return sharedLoadAggregatePluginFromWebDAV(getWebDAVText)
}

export { createAggregatePluginAutoRefresher }
