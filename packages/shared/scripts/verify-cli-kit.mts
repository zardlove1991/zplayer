// packages/shared/scripts/verify-cli-kit.mts
// 门禁①：纯 Node 环境（tsx，无 vitest 插件/DOM 全局）import cli-kit 不抛错 + 关键导出存在。
// 只测 import 成功不够 —— 配套 esbuild metafile 断言在 apps/cli/scripts/build.mjs（门禁②）。
const cliKit = await import('@zplayer/shared/cli-kit')

const required = [
  'setPlatformHttp', 'useHttpClient', 'http', 'proxyUrl', 'proxyResourceUrl',
  'HttpError', 'describeHttpError', 'isHttpError', 'parallelWithLimit', 'cleanDesc',
  'BILI_HEADERS', 'signedGet',
  'createAdapter', 'fullCmsCapabilities',
  'isSearchRelevant', 'filterRelevantResults', 'resolveMediaFromPlayPage',
  'crossSourceSearch', 'CROSS_SEARCH_MAX_TOTAL', 'scoreVideoMatch', 'rankSearchHits',
  'normalizeTitle', 'tmdbNormName', 'cleanTmdbKeyword',
  'fetchTvboxConfig', 'TvboxFetchError', 'parseTvboxConfig', 'mapSiteToSite', 'mapLivesToSources',
  'detectIptvFormat', 'parseM3uSource', 'parseTxtSource',
  'decodeEpgText', 'parseEpg', 'parseEpgXmltv', 'renderCatchupUrl',
  'createMusicAdapterByKey', 'createBuiltinMusicAdapters', 'runMusicSearch', 'ensureNeteaseDeviceId',
  'createNovelAdapters', 'runNovelSearch', 'mergeSourceBooks', 'finalizeMergedResults',
  'novelMergeKey', 'normalizeNovelKey', 'pickBestMatch',
  'stripTitleCategoryTags', 'sanitizeLatestChapterText',
  'createComicAdapters', 'createBuiltinComicAdapters', 'runComicSearch',
  'comicMergeKey', 'mergeComicItems', 'finalizeComicResults', 'stripComicCategoryTags',
  'isM3u8Url', 'isM3u8Body', 'isErrorContentType', 'isPlaceholderUrl',
  'decryptRemoteContent', 'isSyncStale',
] as const

const missing = required.filter(k => !(k in cliKit))
if (missing.length) {
  console.error('[verify-cli-kit] 缺失导出:', missing.join(', '))
  process.exit(1)
}
// 副作用哨兵：abort-shim / persist-migrations 若被拖进来不会在 import 时报错但会污染模块图，
// 靠门禁②兜底；此脚本锁「注入点可用 + 白名单符号齐」。
console.log(`[verify-cli-kit] ok — ${required.length} exports verified`)
