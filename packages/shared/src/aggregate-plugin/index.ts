/**
 * zplayer 聚合插件加载器（移动端 / 桌面端共用）。
 *
 * 插件本体是私有仓库 zplayer-plugin 构建出的单个 JS（platform: 'zplayer-aggregate'），
 * 上传到坚果云 WebDAV 后，两端共用同一份文件。
 *
 * 本模块只做「拉取 → 沙箱解析 → 分发到各 store」的公共逻辑；
 * 唯一平台差异是 WebDAV 文本下载（移动端 uni.request / H5 代理，桌面端 electronAPI fetch），
 * 由各端传入自己的 getWebDAVText 实现。
 */
import { useSettingStore, useSiteStore, type Site } from '../video'
import { useNovelSourceStore } from '../novel'
import { BUILTIN_COMIC_KEYS, useComicSourceStore } from '../comic'
import { BUILTIN_MUSIC_SOURCES, useMusicPluginStore, mountPluginSync, sha256 } from '../music'
import { BUILTIN_AUDIO_SOURCES, enableBuiltinKeys as enableAudioBuiltinKeys, pruneBuiltinKeys as pruneAudioBuiltinKeys, useAudioSubscriptionStore } from '../audio'
import type { IptvImportResult } from '../live'
import { isWebDAVConfigured, type WebDAVConfig } from '../core/webdav'
import type { IptvSource } from '../live'
import { useTorrentSearchStore } from '../torrent-search'
import { normalizeTorrentEngineRule } from '../torrent-search/web-rule'
import type { TorrentSearchSourceConfig } from '../torrent-search/types'

export const AGGREGATE_PLUGIN_PLATFORM = 'zplayer-aggregate'
export const DEFAULT_AGGREGATE_FILENAME = 'zplayer-aggregate.js'

/** 与 zplayer-plugin 私有仓库导出的清单结构一致（运行时类型） */
export interface AggregatePluginManifest {
  platform: string
  id?: string
  name?: string
  version?: string
  /** 插件构建时间戳（插件导入 LWW 的 incoming.updatedAt；缺省取导入时刻 Date.now()）。
   * 缺省（老清单无 builtAt）时主仓库回退 Date.now() ⇒ 每次重拉都覆盖本地编辑/开关——插件清单务必带 builtAt */
  builtAt?: number
  sources?: {
    novel?: unknown[]
    comic?: unknown[]
    /** 内置硬编码漫画适配器开关（copymanga / rela 镜像，按 key 启用） */
    comicBuiltins?: Array<{ key: string; name?: string }>
    video?: unknown[]
    music?: Array<{ platform: string; name?: string; version?: string; code: string }>
    /** 内置硬编码音乐适配器开关（netease / kuwo 等，按 key 启用） */
    musicBuiltins?: Array<{ key: string; name?: string }>
    /** IPTV 直播源（按 id 去重导入，各端 IPTV store 消费） */
    live?: IptvSource[]
    /** M3：音频节目源（按 feedUrl / id upsert 到 audio-subscription store） */
    audio?: Array<{ feedUrl?: string, id?: string, sourceKind?: 'rss' | 'itunes' | 'lrts' | 'netease' | 'ximalaya', title: string, author?: string, cover?: string }>
    /**
      内置硬编码音频适配器开关（lrts / netease，按 key 启用）。
      设计同 musicBuiltins / comicBuiltins：plugin 推 key，主程序按白名单校验后启用对应 adapter。
    */
    audioBuiltins?: Array<{ key: string, name?: string }>
    /** 磁力网页源（纸鸢磁力引擎条目 + 包装 id/name/enabled；toValidTorrentSource 校验后 upsert 到 torrent-search store） */
    torrent?: unknown[]
  }
}

export interface AggregatePluginStats {
  novel: number
  comic: number
  video: number
  live: number
  music: number
  audio: number
  torrent: number
}

export interface AggregatePluginLoadResult {
  manifest: { id: string; name: string; version: string }
  /** 清单里的源数量 */
  total: AggregatePluginStats
  /** 实际新增到本地 store 的数量 */
  added: AggregatePluginStats
  /** 已存在/安装失败跳过数量 */
  skipped: AggregatePluginStats
}

/** 各端 WebDAV 文本下载函数签名（文件不存在返回 null）。 */
export type WebDAVTextGetter = (config: WebDAVConfig, filename: string) => Promise<string | null>

/** 各端直播源导入回调：写入本端 IPTV store，返回新增/更新数量。 */
export type AggregateLiveImporter = (sources: IptvSource[]) => IptvImportResult
let liveImporter: AggregateLiveImporter | null = null
/** 注册直播源导入回调（mobile / desktop 各自的 IPTV store），可传 null 注销。 */
export function setAggregateLiveImporter(fn: AggregateLiveImporter | null) {
  liveImporter = fn
}

function emptyStats(): AggregatePluginStats {
  return { novel: 0, comic: 0, video: 0, live: 0, music: 0, audio: 0, torrent: 0 }
}

/** createAdapter 支持的 Site.type 集合，用于远程清单逐条校验。 */
const SITE_TYPES = new Set<string>([
  't0',
  't1',
  't3-alist',
  't3-appys-v2',
  't4-drpys',
  't4-drpyjs0',
  't4-catvod',
  'bilibili',
])

/** 把远程 video 条目归一化为合法 Site，非法条目返回 null（计入 skipped）。 */
function toValidSite(item: unknown): Site | null {
  if (!item || typeof item !== 'object') return null
  const s = item as Record<string, unknown>
  if (typeof s.id !== 'string' || !s.id) return null
  if (typeof s.name !== 'string' || !s.name) return null
  if (typeof s.url !== 'string' || !s.url) return null
  if (typeof s.type !== 'string' || !SITE_TYPES.has(s.type)) return null
  return {
    id: s.id,
    name: s.name,
    url: s.url,
    type: s.type as Site['type'],
    enabled: s.enabled !== false,
    // string ext 是合法形态(t3-appys-v2 的 API 地址 / t4-drpys 的脚本 URL 都在 string ext 里,
    // factory.ts 按两种形态分发),不能剥掉 —— 否则远程导入的这类源表现为空 api(2026-09 审计 2.3.2)
    ext: typeof s.ext === 'string'
      ? s.ext
      : (s.ext && typeof s.ext === 'object' ? s.ext : undefined),
    updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : undefined,
  }
}

/** 把清单 torrent 条目归一化为 web 源配置，非法返回 null（计入 skipped）。
 * 清单条目 = 纸鸢磁力引擎条目 + 包装字段（id 必填、name/enabled 可选）；
 * 外部跳转型（isExternalEngine）与缺 stepConfig.parser.itemFields.title 的条目不导入。 */
function toValidTorrentSource(item: unknown, builtAt: number): TorrentSearchSourceConfig | null {
  const e = item as Record<string, unknown>
  if (!e || typeof e !== 'object') return null
  if (typeof e.id !== 'string' || !e.id) return null
  if (e.isExternalEngine === true) return null
  const engineUrl = typeof e.engineUrl === 'string' ? e.engineUrl : ''
  const rule = normalizeTorrentEngineRule(engineUrl, e.stepConfig)
  if (!rule) return null
  const safeName = (v: unknown) => (typeof v === 'string' && v.trim() ? v : '')
  return {
    id: e.id,
    name: safeName(e.name) || safeName(e.engineName) || '未命名磁力源',
    kind: 'web',
    baseURL: engineUrl,
    rule,
    enabled: e.enabled !== false,
    updatedAt: builtAt,
  }
}

/**
 * 沙箱执行插件代码并校验为聚合清单。
 * 复用 MusicFree 插件沙箱（Function + module.exports），只读不注册为音乐平台。
 */
export function parseAggregatePlugin(code: string, path: string): AggregatePluginManifest {
  const mounted = mountPluginSync(code, path)
  const raw = mounted.raw as AggregatePluginManifest
  if (raw?.platform !== AGGREGATE_PLUGIN_PLATFORM) {
    throw new Error(`聚合插件 platform 校验失败（期望 ${AGGREGATE_PLUGIN_PLATFORM}，实际 ${raw?.platform ?? '无'}）`)
  }
  if (!raw.sources || typeof raw.sources !== 'object') {
    throw new Error('聚合插件缺少 sources 字段')
  }
  return raw
}

/**
 * 把清单资源分发到各 store（按各自去重规则）：
 * - novel/comic：importRules（按 origin 去重 + LWW 更新，坏条目跳过）
 * - comicBuiltins：内置硬编码漫画适配器开关逐个 enableBuiltinKey（幂等，非法 key 跳过）
 * - video：importSites（按 id upsert，先逐条校验 type）
 * - music：内嵌 MusicFree 插件逐个 installPlugin / replacePlugin（按 hash 去重，
 *   升级原子化：失败保留旧插件；清单不再下发的聚合托管插件自动卸载）
 *   + musicBuiltins 内置音乐适配器开关批量 enableBuiltinKeys
 * - live：经各端 setAggregateLiveImporter 注册的回调写入 IPTV store（按 id upsert）
 * - torrent：纸鸢磁力网页源校验归一后 upsert 到 torrent-search store（按 id upsert + LWW）
 */
export async function applyAggregatePlugin(raw: AggregatePluginManifest): Promise<AggregatePluginLoadResult> {
  const novelStore = useNovelSourceStore()
  const comicStore = useComicSourceStore()
  const siteStore = useSiteStore()
  const musicStore = useMusicPluginStore()

  const novelSources = Array.isArray(raw.sources?.novel) ? raw.sources.novel : []
  const comicSources = Array.isArray(raw.sources?.comic) ? raw.sources.comic : []
  const comicBuiltinSources = Array.isArray(raw.sources?.comicBuiltins) ? raw.sources.comicBuiltins : []
  const videoSources = Array.isArray(raw.sources?.video) ? raw.sources.video : []
  const musicSources = Array.isArray(raw.sources?.music) ? raw.sources.music : []
  const musicBuiltinSources = Array.isArray(raw.sources?.musicBuiltins) ? raw.sources.musicBuiltins : []

  // 音频节目源（2026-08-26 LRTS 改造后）：归一化为 { id, sourceKind, feedUrl?, title, author?, cover? }。
  // 校验：必须有 id（含 `:` 前缀）或 feedUrl；缺 title 丢弃。
  // 这样 plugin 可以推 RSS 节目 `{ feedUrl, title }`、LRTS 节目 `{ id: 'lrts:<bookId>', sourceKind: 'lrts', title }`
  // 或网易云电台 `{ id: 'netease:<radioId>', sourceKind: 'netease', title }`、
  // 喜马拉雅 `{ id: 'ximalaya:<albumId>', sourceKind: 'ximalaya', title }`。
  const rawAudioSources = Array.isArray(raw.sources?.audio) ? raw.sources.audio : []
  const validAudioSources: Array<{
    id?: string
    sourceKind?: 'rss' | 'itunes' | 'lrts' | 'netease' | 'ximalaya'
    feedUrl?: string
    title: string
    author?: string
    cover?: string
  }> = []
  let skippedAudioNormalized = 0
  for (const item of rawAudioSources) {
    const a = item as unknown as Record<string, unknown>
    if (!a || typeof a.title !== 'string' || !a.title.trim()) {
      skippedAudioNormalized++
      continue
    }
    // id 或 feedUrl 至少要有一个
    const hasId = typeof a.id === 'string' && a.id.includes(':')
    const hasFeedUrl = typeof a.feedUrl === 'string' && (a.feedUrl as string).trim()
    if (!hasId && !hasFeedUrl) {
      skippedAudioNormalized++
      continue
    }
    validAudioSources.push({
      id: hasId ? (a.id as string) : undefined,
      sourceKind: (typeof a.sourceKind === 'string'
        ? (a.sourceKind as 'rss' | 'itunes' | 'lrts' | 'netease' | 'ximalaya')
        : undefined),
      feedUrl: hasFeedUrl ? (a.feedUrl as string) : undefined,
      title: a.title as string,
      author: typeof a.author === 'string' ? a.author : undefined,
      cover: typeof a.cover === 'string' ? a.cover : undefined,
    })
  }

  // 直播源：仅保留有 id + 非空 url 的条目，type/enabled 归一化（远程源默认启用）
  const liveSources: IptvSource[] = []
  let skippedLiveNormalized = 0
  for (const item of (Array.isArray(raw.sources?.live) ? raw.sources.live : [])) {
    const s = item as unknown as Record<string, unknown>
    if (!s || typeof s.id !== 'string' || !s.id || typeof s.url !== 'string' || !s.url.trim()) {
      skippedLiveNormalized++
      continue
    }
    liveSources.push({
      id: s.id,
      name: typeof s.name === 'string' ? s.name : s.id,
      url: s.url,
      type: s.type === 'manual' ? 'manual' : 'remote',
      enabled: s.enabled !== false,
      epgUrl: typeof s.epgUrl === 'string' ? s.epgUrl : undefined,
      lastSyncAt: typeof s.lastSyncAt === 'number' ? s.lastSyncAt : undefined,
    })
  }

  // 视频站点：先逐条校验，非法条目（缺字段 / 未知 type）直接跳过，
  // 避免一条坏数据让整个 importSites 失败或等到 createAdapter 才炸。
  const validVideoSources: Site[] = []
  for (const item of videoSources) {
    const site = toValidSite(item)
    if (site) validVideoSources.push(site)
  }
  const skippedVideo = videoSources.length - validVideoSources.length

  // 磁力网页源：先归一化（非法条目计入 skipped），total 按清单条目数计
  const rawTorrentSources = Array.isArray(raw.sources?.torrent) ? raw.sources.torrent : []
  const builtAt = typeof raw.builtAt === 'number' && raw.builtAt > 0 ? raw.builtAt : Date.now()
  const validTorrentSources: TorrentSearchSourceConfig[] = []
  for (const item of rawTorrentSources) {
    const src = toValidTorrentSource(item, builtAt)
    if (src) validTorrentSources.push(src)
  }
  const skippedTorrent = rawTorrentSources.length - validTorrentSources.length

  const result: AggregatePluginLoadResult = {
    manifest: { id: raw.id ?? '', name: raw.name ?? '聚合插件', version: raw.version ?? '' },
    total: {
      novel: novelSources.length,
      comic: comicSources.length + comicBuiltinSources.length,
      video: videoSources.length,
      live: liveSources.length,
      music: musicSources.length + musicBuiltinSources.length,
      audio: rawAudioSources.length,
      torrent: rawTorrentSources.length,
    },
    added: emptyStats(),
    skipped: emptyStats(),
  }

  // 小说规则（按 origin 去重）
  try {
    result.added.novel = novelStore.importRules(JSON.stringify(novelSources))
    result.skipped.novel = Math.max(0, novelSources.length - result.added.novel)
  }
  catch (e) {
    console.warn('[aggregate-plugin] novel import failed:', e)
  }

  // 漫画规则（按 origin 去重）
  let comicRulesAdded = 0
  try {
    comicRulesAdded = comicStore.importRules(JSON.stringify(comicSources))
  }
  catch (e) {
    console.warn('[aggregate-plugin] comic import failed:', e)
  }

  // 内置硬编码漫画适配器开关（copymanga / rela 镜像，按 key 幂等启用）
  let comicBuiltinsAdded = 0
  try {
    const allValidComicBuiltinKeys = new Set(BUILTIN_COMIC_KEYS)
    const manifestComicBuiltinKeys = new Set<string>()
    for (const item of comicBuiltinSources) {
      if (!item?.key || !allValidComicBuiltinKeys.has(item.key)) continue
      manifestComicBuiltinKeys.add(item.key)
      if (comicStore.hasBuiltinKey(item.key)) continue
      comicStore.enableBuiltinKey(item.key)
      comicBuiltinsAdded++
    }
    // 清单是内置源开关的唯一来源：不再下发的 key 需要撤销，非法 key 自然被过滤。
    comicStore.pruneBuiltinKeys([...manifestComicBuiltinKeys])
  }
  catch (e) {
    console.warn('[aggregate-plugin] comic builtins enable failed:', e)
  }
  result.added.comic = comicRulesAdded + comicBuiltinsAdded
  result.skipped.comic = Math.max(0, comicSources.length + comicBuiltinSources.length - result.added.comic)

  // 视频站点（按 id upsert，内容变化时更新镜像 URL / 扩展参数）
  try {
    const imported = siteStore.importSites(validVideoSources)
    result.added.video = imported.added
    result.skipped.video = skippedVideo + Math.max(
      0,
      validVideoSources.length - imported.added - imported.updated,
    )
  }
  catch (e) {
    console.warn('[aggregate-plugin] video import failed:', e)
  }

  // 直播源（按 id upsert，写入各端 IPTV store）
  try {
    let importedLive: IptvImportResult | null = null
    if (liveSources.length > 0) {
      if (!liveImporter) {
        console.warn('[aggregate-plugin] live importer 未注册（setAggregateLiveImporter），跳过直播源导入')
        result.skipped.live += liveSources.length
      }
      else {
        importedLive = liveImporter(liveSources)
        result.added.live = importedLive.added
      }
    }
    if (importedLive) {
      result.skipped.live += Math.max(0, liveSources.length - importedLive.added - importedLive.updated)
    }
    result.skipped.live += skippedLiveNormalized
  }
  catch (e) {
    console.warn('[aggregate-plugin] live import failed:', e)
    result.skipped.live = liveSources.length
  }

  // 内置硬编码音乐适配器开关（netease / kuwo 等，按 key 幂等批量启用）
  let musicBuiltinsAdded = 0
  try {
    const validMusicBuiltinKeys = musicBuiltinSources
      .map(s => s?.key)
      .filter((key): key is string =>
        typeof key === 'string' && (BUILTIN_MUSIC_SOURCES as readonly string[]).includes(key))
    musicBuiltinsAdded = musicStore.enableBuiltinKeys(validMusicBuiltinKeys)
    // 清单是内置源开关的唯一来源：不再下发的 key 需要撤销，非法 key 自然被过滤。
    musicStore.pruneBuiltinKeys(validMusicBuiltinKeys)
  }
  catch (e) {
    console.warn('[aggregate-plugin] music builtins enable failed:', e)
  }

  // 内嵌音乐插件（MusicFree 兼容），逐个安装，单个失败不阻塞整体。
  // 已安装同 platform 插件时：hash 相同视为已存在（跳过）；hash 不同走 replacePlugin
  // 原子升级——新代码 mount 成功才替换，失败保留旧插件，同时保留 order/userVariables。
  // 同步 sha256(code) 与 installPlugin/replacePlugin 内部 mountPlugin 的 hash 同源。
  for (const item of musicSources) {
    if (!item?.code || !item?.platform) {
      result.skipped.music++
      continue
    }
    try {
      const existing = musicStore.plugins.find(p => p.platform === item.platform)
      if (existing) {
        const codeHash = sha256(item.code)
        if (codeHash === existing.hash) {
          result.skipped.music++
          continue
        }
        await musicStore.replacePlugin(existing.hash, item.code, `aggregate:${item.platform}`)
      }
      else {
        await musicStore.installPlugin(item.code, `aggregate:${item.platform}`)
      }
      result.added.music++
    }
    catch (e) {
      result.skipped.music++
      console.warn(`[aggregate-plugin] music plugin ${item.platform} install skipped:`, e)
    }
  }

  // 清理聚合清单不再下发的托管插件（path 以 aggregate: 开头 = 由聚合插件安装），
  // 避免旧清单内嵌插件（如 qq-aggregate / qianqian-aggregate）在升级后残留。
  const declaredMusicPlatforms = new Set(
    musicSources
      .map(s => s?.platform)
      .filter((p): p is string => typeof p === 'string' && !!p)
  )
  for (const plugin of [...musicStore.plugins]) {
    if (plugin.path.startsWith('aggregate:') && !declaredMusicPlatforms.has(plugin.platform)) {
      musicStore.uninstallPlugin(plugin.hash)
    }
  }

  result.added.music += musicBuiltinsAdded
  result.skipped.music = Math.max(0, musicSources.length + musicBuiltinSources.length - result.added.music)

  // 音频节目源（按 id / feedUrl upsert 到 audio-subscription store；P0 通常为空数组）
  // upsertShow 内置保留 prev.subscribed（plugin 不擅自激活用户已取消的节目），
  // lastFetchedAt 保留 prev.lastFetchedAt（用户的真实拉取时间不被抹掉），
  // 返回的 { added, updated, skipped } 用于 stats 计数；不拉取 RSS（plugin 离线元数据）。
  try {
    const audioStore = useAudioSubscriptionStore()
    const { added, updated, skipped } = audioStore.applyPluginImports(validAudioSources)
    result.added.audio = added
    // skipped.audio = 我这边归一化跳过的 + plugin 内部跳过的；
    // validAudioSources.length == added + updated + skipped(plugin) 恒成立，
    // 不再加 max(0, valid - added - updated)（那是 plugin-internal skipped 的再算一次，会双重计数）。
    result.skipped.audio = skippedAudioNormalized + skipped
  }
  catch (e) {
    console.warn('[aggregate-plugin] audio import failed:', e)
    result.skipped.audio = rawAudioSources.length
  }

  // 内置硬编码音频适配器开关（lrts / netease，按 key 幂等批量启用，复用 musicBuiltins 模式）
  const audioBuiltinSources = Array.isArray(raw.sources?.audioBuiltins) ? raw.sources.audioBuiltins : []
  try {
    const validAudioBuiltinKeys = audioBuiltinSources
      .map(s => s?.key)
      .filter((key): key is string =>
        typeof key === 'string' && (BUILTIN_AUDIO_SOURCES as readonly string[]).includes(key))
    // 复用 audio factory 的 enableBuiltinKeys / pruneBuiltinKeys（适配器内部维护 builtinsEnabled Set）
    enableAudioBuiltinKeys(validAudioBuiltinKeys)
    pruneAudioBuiltinKeys(validAudioBuiltinKeys)
  }
  catch (e) {
    console.warn('[aggregate-plugin] audio builtins enable failed:', e)
  }

  // 磁力网页源（纸鸢磁力引擎规则，upsert 到 torrent-search store；清单是插件源的唯一事实源，
  // 本地编辑靠 LWW（清单 builtAt vs 用户 updatedAt）不被重拉回滚）
  try {
    const imported = useTorrentSearchStore().importWebSources(validTorrentSources)
    result.added.torrent = imported.added
    result.skipped.torrent = skippedTorrent + imported.skipped
  }
  catch (e) {
    console.warn('[aggregate-plugin] torrent import failed:', e)
    result.skipped.torrent = rawTorrentSources.length
  }

  return result
}

/** 从 WebDAV 拉取聚合插件并分发，返回统计。文件不存在/校验失败抛 Error。 */
export async function loadAggregatePlugin(
  getWebDAVText: WebDAVTextGetter,
  config: WebDAVConfig,
  filename: string = DEFAULT_AGGREGATE_FILENAME,
): Promise<AggregatePluginLoadResult> {
  if (!config || !isWebDAVConfigured(config)) {
    throw new Error('未配置 WebDAV，请先到「数据同步」填写地址')
  }
  const code = await getWebDAVText(config, filename)
  if (code == null) {
    throw new Error(`远端文件 ${filename} 不存在，请先构建并上传聚合插件`)
  }
  // 桌面端 getter 对 304（内容未变）返回 ''：主动轮询场景静默跳过，不算错误也不写加载统计。
  // 与 null（文件不存在）严格区分——后者对「手动拉取」仍是要暴露的故障。
  if (code === '') {
    return {
      manifest: { id: 'aggregate-unchanged', name: '插件未变化', version: '0' },
      total: { novel: 0, comic: 0, video: 0, live: 0, music: 0, audio: 0, torrent: 0 },
      added: { novel: 0, comic: 0, video: 0, live: 0, music: 0, audio: 0, torrent: 0 },
      skipped: { novel: 0, comic: 0, video: 0, live: 0, music: 0, audio: 0, torrent: 0 },
    }
  }
  const raw = parseAggregatePlugin(code, `webdav:${filename}`)
  const result = await applyAggregatePlugin(raw)

  // 持久化加载结果摘要
  const settingStore = useSettingStore()
  const added = result.added
  settingStore.updateAggregatePlugin({
    lastLoadedAt: Date.now(),
    lastStats: `小说 ${added.novel} / 漫画 ${added.comic} / 视频 ${added.video} / 直播 ${added.live} / 音乐 ${added.music} / 听书 ${added.audio} / 磁力 ${added.torrent}`,
  })
  return result
}

/** 按当前设置（WebDAV 配置 + 聚合插件设置）拉取并导入，供页面/启动钩子调用。 */
export async function loadAggregatePluginFromWebDAV(
  getWebDAVText: WebDAVTextGetter,
): Promise<AggregatePluginLoadResult> {
  const settingStore = useSettingStore()
  return loadAggregatePlugin(getWebDAVText, settingStore.webdavConfig, settingStore.aggregatePlugin.filename)
}

export interface AggregatePluginAutoRefresherOptions {
  load: () => Promise<AggregatePluginLoadResult>
  intervalMs?: number
  onLoaded?: (result: AggregatePluginLoadResult) => void
  onError?: (error: unknown) => void
}

/**
 * 聚合插件自动刷新器：合并并发请求，并用间隔节流前台刷新，避免频繁下载 WebDAV 文件。
 */
export function createAggregatePluginAutoRefresher(options: AggregatePluginAutoRefresherOptions) {
  const intervalMs = options.intervalMs ?? 5 * 60 * 1000
  let lastAttemptAt = 0
  let pending: Promise<void> | null = null

  async function refresh(force = false): Promise<void> {
    if (pending) return pending
    const now = Date.now()
    if (!force && now - lastAttemptAt < intervalMs) return

    lastAttemptAt = now
    pending = (async () => {
      try {
        options.onLoaded?.(await options.load())
      }
      catch (error) {
        options.onError?.(error)
      }
      finally {
        pending = null
      }
    })()
    return pending
  }

  return { refresh }
}
