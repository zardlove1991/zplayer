// WebDAV 媒体墙的每卡取图状态机：目录内置封面 → 同级 sidecar → TMDB 海报 → 首帧 → 图标。
// 所有异步结果都绑定一个 generation，reset（换目录/切 tab）后迟到结果直接丢弃。
//
// 降级可见性：TMDB 不可用（无 Key / 请求失败 / 海报图加载失败）时原本静默退化成抽帧，
// 用户只看到「封面很糊」却不知道原因。这里把原因记进 degraded，由视图层出提示条。
//
// 缓存：跨目录 LRU（默认 300 条，会话内存）。
//   串行队列下 26 个文件最坏要几分钟），且抽帧结果没有复用价值。
//   现在 infos 只放「当前视图」，命中的历史结论走 cache（键 = 账号 id + 路径）。
//   sidecar 这类「经代理 URL 取图」的条目额外记 sourceHref：代理地址里带会话 token，
//   复用时按当前账号重新拼 URL，不能直接用旧地址。
import { reactive, ref, type Ref } from 'vue'
import { extractVideoFrame } from '@/utils/dav-frame'
import { isThumbableVideo, parseMediaName, pickSidecarImage } from '@/utils/dav-media'
import type { WebDAVDirEntry } from '@/utils/webdav'

export type WallImageKind = 'sidecar' | 'poster' | 'frame'

/**
 * TMDB 链路降级原因（供视图层出提示）：
 * - no-key        未配置 Key（或未注入 tmdb），压根没查
 * - request-failed 查了但请求失败（被墙 / 代理不通 / 429）
 * - poster-failed  查到海报地址但图取不到（<img> onerror 或代取失败）
 */
export type WallDegradeReason = 'no-key' | 'request-failed' | 'poster-failed'

export interface WallDegraded {
  reason: WallDegradeReason
  /** 当前视图内已降级的卡片数（换目录清零） */
  count: number
}

export interface WallMediaInfo {
  state: 'pending' | 'ready' | 'icon'
  imageUrl?: string
  imageKind?: WallImageKind
  /** 生成 imageUrl 的远端路径（仅 sidecar：走本机代理取图）。命中缓存时按当前账号重建 URL。 */
  sourceHref?: string
  year?: string
  vote?: number
}

export interface MediaWallDeps {
  proxyUrl: (fullPath: string) => string
  getApiKey: () => string
  tmdb?: (key: string, title: string, year?: string) => Promise<{ posterUrl?: string; year?: string; voteAverage?: number } | null>
  /**
   * 海报地址 → 可直接给 <img> 的地址。桌面壳注入「主进程代取 → data URL」：
   * image.tmdb.org 国内直连被墙，Chromium <img> 拉不到（Tauri 壳没有 session PAC 可用）。
   * 缺省原样返回（测试与无代理环境保持旧行为）。
   */
  resolvePoster?: (url: string) => Promise<string>
  extractFrame?: (src: string) => Promise<string | null>
  /** 缓存键（默认用 href）。账号相关时要带账号 id，避免不同账号串图。 */
  cacheKeyOf?: (href: string) => string
}

const TMDB_CONCURRENCY = 2
const FRAME_CONCURRENCY = 1
/** 跨目录 LRU 上限（设计稿 §3.6：300 条会话内存） */
const CACHE_LIMIT = 300
/** 「取不到图」的结论只缓存 5 分钟：代理临时不可用不该让整场会话都是图标 */
const ICON_TTL_MS = 5 * 60_000

interface MediaMeta {
  video: WebDAVDirEntry
  title: string
  year?: string
  /** 目录封面：只走 sidecar → TMDB，失败直接图标，不抽帧（目录不是视频文件） */
  folder?: boolean
}

interface CacheEntry {
  info: WallMediaInfo
  at: number
}

export function useDavMediaWall(deps: MediaWallDeps): {
  infos: Map<string, WallMediaInfo>
  request: (video: WebDAVDirEntry, siblings: WebDAVDirEntry[], folder?: boolean, insideCover?: WebDAVDirEntry | null) => void
  requestFolder: (entry: WebDAVDirEntry, siblings: WebDAVDirEntry[], insideCover?: WebDAVDirEntry | null) => void
  requestFolders: (entries: WebDAVDirEntry[], siblings: WebDAVDirEntry[], insideCoverOf?: (entry: WebDAVDirEntry) => WebDAVDirEntry | null | undefined) => void
  markImageFailed: (href: string) => void
  reset: () => void
  clearCache: () => void
  /** TMDB 链路降级状态（null = 当前视图没有降级） */
  degraded: Ref<WallDegraded | null>
} {
  const infos = reactive(new Map<string, WallMediaInfo>())
  const meta = new Map<string, MediaMeta>()
  /** 已锁定的目录内置封面：探测晚于卡片懒加载请求时，线上结果不能把它覆盖掉 */
  const insidePinned = new Set<string>()
  const tmdbQueue: string[] = []
  const frameQueue: string[] = []
  /** 跨目录缓存（Map 保持插入序 = LRU 序） */
  const cache = new Map<string, CacheEntry>()
  let tmdbActive = 0
  let frameActive = 0
  let generation = 0
  const degraded = ref<WallDegraded | null>(null)

  /** 记一次降级：原因以最近一次为准（用户最关心「现在为什么没海报」），计数累加 */
  const noteDegraded = (reason: WallDegradeReason) => {
    degraded.value = { reason, count: (degraded.value?.count ?? 0) + 1 }
  }

  const cacheKey = (href: string) => (deps.cacheKeyOf ? deps.cacheKeyOf(href) : href)

  /** 读缓存并提升为「最近使用」；图标态过期即视为未命中（允许重试）。 */
  const cacheGet = (href: string): WallMediaInfo | undefined => {
    const key = cacheKey(href)
    const hit = cache.get(key)
    if (!hit) return undefined
    // pending 不是可复用的结论（旧版本可能已经写进会话缓存）：当作未命中，重新排队
    if (hit.info.state === 'pending') {
      cache.delete(key)
      return undefined
    }
    if (hit.info.state === 'icon' && Date.now() - hit.at > ICON_TTL_MS) {
      cache.delete(key)
      return undefined
    }
    cache.delete(key)
    cache.set(key, hit)
    return hit.info
  }

  const cacheSet = (href: string, info: WallMediaInfo) => {
    const key = cacheKey(href)
    cache.delete(key)
    cache.set(key, { info, at: Date.now() })
    while (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
    }
  }

  const patch = (href: string, value: Partial<WallMediaInfo>) => {
    // 内置封面已锁定：迟到的 TMDB/抽帧结果一律丢弃（图片加载失败会先解锁再降级）
    if (insidePinned.has(href)) return
    const current = infos.get(href)
    if (!current) return
    const next = { ...current, ...value }
    infos.set(href, next)
    // pending 只是「正在取」的瞬时态：写进缓存后，切目录再回来会命中它并提前 return，
    // 队列里的任务已经被 reset 清掉 → 卡片永远停在骨架。只缓存终态（ready / icon）。
    if (next.state !== 'pending') cacheSet(href, next)
  }

  const icon = (href: string) => patch(href, { state: 'icon', imageUrl: undefined, imageKind: undefined, sourceHref: undefined })

  const enqueueFrameOrIcon = (href: string) => {
    const item = meta.get(href)
    if (!item) return
    if (item.folder) {
      icon(href)
      return
    }
    if (isThumbableVideo(item.video.name)) {
      if (!frameQueue.includes(href)) frameQueue.push(href)
      pumpFrame()
      return
    }
    icon(href)
  }

  const applyTmdb = (
    href: string,
    result: { posterUrl?: string; year?: string; voteAverage?: number } | null,
    jobGeneration: number,
  ) => {
    if (!infos.has(href)) return
    // 查得到条目但没有海报（TMDB 侧缺图）不算降级：那是内容本身没有，不该弹提示
    if (!result?.posterUrl) {
      enqueueFrameOrIcon(href)
      return
    }
    // 先落到 const：闭包里 TS 不保留参数上的属性窄化
    const posterUrl = result.posterUrl.replace('/w185', '/w342')
    const year = result.year
    const vote = result.voteAverage
    const apply = (imageUrl: string) => {
      if (jobGeneration !== generation) return
      patch(href, {
        state: 'ready',
        imageUrl,
        imageKind: 'poster',
        sourceHref: undefined,
        year: year ?? infos.get(href)?.year,
        vote,
      })
    }
    if (!deps.resolvePoster) {
      apply(posterUrl)
      return
    }
    // 图床直连被墙：交主进程代取成 data URL。取不到按「海报取不到」降级并提示，
    // 而不是让 <img> 静默 onerror 后悄悄换成抽帧。
    Promise.resolve(deps.resolvePoster(posterUrl))
      .then((resolved) => {
        if (jobGeneration !== generation) return
        if (!resolved) {
          noteDegraded('poster-failed')
          enqueueFrameOrIcon(href)
          return
        }
        apply(resolved)
      })
      .catch(() => {
        if (jobGeneration !== generation) return
        noteDegraded('poster-failed')
        enqueueFrameOrIcon(href)
      })
  }

  const pumpTmdb = () => {
    while (tmdbActive < TMDB_CONCURRENCY && tmdbQueue.length) {
      const href = tmdbQueue.shift()!
      const item = meta.get(href)
      if (!item || !infos.has(href)) continue
      const key = deps.getApiKey()
      if (!key || !deps.tmdb) {
        noteDegraded('no-key')
        enqueueFrameOrIcon(href)
        continue
      }
      const jobGeneration = generation
      tmdbActive++
      let pending: Promise<{ posterUrl?: string; year?: string; voteAverage?: number } | null>
      try {
        pending = Promise.resolve(deps.tmdb(key, item.title, item.year))
      }
      catch {
        tmdbActive--
        noteDegraded('request-failed')
        enqueueFrameOrIcon(href)
        continue
      }
      pending
        .then((result) => {
          if (jobGeneration !== generation) return
          applyTmdb(href, result, jobGeneration)
        })
        .catch(() => {
          if (jobGeneration !== generation) return
          noteDegraded('request-failed')
          enqueueFrameOrIcon(href)
        })
        .finally(() => {
          tmdbActive--
          pumpTmdb()
        })
    }
  }

  const pumpFrame = () => {
    while (frameActive < FRAME_CONCURRENCY && frameQueue.length) {
      const href = frameQueue.shift()!
      const item = meta.get(href)
      if (!item || !infos.has(href)) continue
      const jobGeneration = generation
      const run = deps.extractFrame ?? ((src: string) => extractVideoFrame(src))
      frameActive++
      let pending: Promise<string | null>
      try {
        pending = Promise.resolve(run(deps.proxyUrl(item.video.href)))
      }
      catch {
        frameActive--
        icon(href)
        continue
      }
      pending
        .then((url) => {
          if (jobGeneration !== generation || !infos.has(href)) return
          if (url) patch(href, { state: 'ready', imageUrl: url, imageKind: 'frame', sourceHref: undefined })
          else icon(href)
        })
        .catch(() => {
          if (jobGeneration !== generation || !infos.has(href)) return
          icon(href)
        })
        .finally(() => {
          frameActive--
          pumpFrame()
        })
    }
  }

  const request = (
    video: WebDAVDirEntry,
    siblings: WebDAVDirEntry[],
    folder = false,
    insideCover: WebDAVDirEntry | null = null,
  ) => {
    const href = video.href
    const parsed = parseMediaName(video.name)

    // 目录自带的 cover.jpg（探测发现）：用户自己的图优先于同级 sidecar / TMDB 海报。
    // 探测结果可能晚于卡片的懒加载请求（此时 TMDB 已在路上甚至已出图）：内置封面仍要锁定，
    // 由 insidePinned 把迟到的线上结果丢弃。
    if (insideCover) {
      const current = infos.get(href)
      if (insidePinned.has(href) && current?.sourceHref === insideCover.href) return
      meta.set(href, { video, title: parsed.title, year: parsed.year, folder })
      insidePinned.add(href)
      infos.set(href, {
        state: 'ready',
        imageUrl: deps.proxyUrl(insideCover.href),
        imageKind: 'sidecar',
        sourceHref: insideCover.href,
        year: parsed.year,
      })
      cacheSet(href, infos.get(href)!)
      return
    }

    if (infos.has(href)) return

    meta.set(href, { video, title: parsed.title, year: parsed.year, folder })

    // 命中跨目录缓存：直接复用结论，不再发请求 / 不再抽帧
    const hit = cacheGet(href)
    if (hit) {
      infos.set(href, {
        ...hit,
        imageUrl: hit.sourceHref ? deps.proxyUrl(hit.sourceHref) : hit.imageUrl,
      })
      return
    }

    const sidecar = pickSidecarImage(video.name, siblings)
    if (sidecar) {
      infos.set(href, {
        state: 'ready',
        imageUrl: deps.proxyUrl(sidecar.href),
        imageKind: 'sidecar',
        sourceHref: sidecar.href,
        year: parsed.year,
      })
      cacheSet(href, infos.get(href)!)
      return
    }

    infos.set(href, { state: 'pending', year: parsed.year })
    if (deps.getApiKey() && deps.tmdb) {
      if (!tmdbQueue.includes(href)) tmdbQueue.push(href)
      pumpTmdb()
    }
    else {
      noteDegraded('no-key')
      enqueueFrameOrIcon(href)
    }
  }

  const markImageFailed = (href: string) => {
    const info = infos.get(href)
    if (!info || info.state === 'icon') return
    // 内置封面本身坏图：解锁，让降级链（TMDB → 抽帧）重新接管
    insidePinned.delete(href)
    if (info.imageKind === 'poster') {
      noteDegraded('poster-failed')
      enqueueFrameOrIcon(href)
      return
    }
    // sidecar 失败后仍按优先级尝试 TMDB，其次抽帧
    if (info.imageKind === 'sidecar' && deps.getApiKey() && deps.tmdb) {
      patch(href, { state: 'pending', imageUrl: undefined, imageKind: undefined, sourceHref: undefined })
      if (!tmdbQueue.includes(href)) tmdbQueue.push(href)
      pumpTmdb()
      return
    }
    enqueueFrameOrIcon(href)
  }

  const reset = () => {
    generation++
    infos.clear()
    meta.clear()
    insidePinned.clear()
    tmdbQueue.length = 0
    frameQueue.length = 0
    // 降级提示按视图计：换目录重新统计，不把上一个目录的失败带过来
    degraded.value = null
    // 跨目录缓存保留：切目录再回来直接命中，不用重抽帧
  }

  const clearCache = () => {
    cache.clear()
  }

  const requestFolder = (entry: WebDAVDirEntry, siblings: WebDAVDirEntry[], insideCover?: WebDAVDirEntry | null) =>
    request(entry, siblings, true, insideCover)
  const requestFolders = (
    entries: WebDAVDirEntry[],
    siblings: WebDAVDirEntry[],
    insideCoverOf?: (entry: WebDAVDirEntry) => WebDAVDirEntry | null | undefined,
  ) => {
    for (const entry of entries) requestFolder(entry, siblings, insideCoverOf?.(entry))
  }

  return { infos, request, requestFolder, requestFolders, markImageFailed, reset, clearCache, degraded }
}
