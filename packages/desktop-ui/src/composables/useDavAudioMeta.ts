// WebDAV 目录里的音乐刮削状态机（镜像 useDavMediaWall 的 generation / LRU / 并发骨架）。
// 数据优先级：内嵌标签 + 内嵌封面/USLT → 同名 .lrc / 图片 sidecar → 在线音乐适配器。
// 标签在渲染层解析：从本机 /dav 代理用 Range 读前缀字节，双壳共用一条路径，
// 不需要 Rust/ Electron 主进程改动；任何一层失败都静默降级，绝不阻塞起播。
import { reactive } from 'vue'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import { base64ToBytes } from '@zplayer/shared/core'
import {
  buildSearchKeyword, crossSourceSearchPage, fetchLyricsWithFallback, matchSong,
} from '@zplayer/shared/music'
import type { LyricData, MusicSong } from '@zplayer/shared/music'
import type { HttpRequestOptions } from '@zplayer/shared/core'
import { getDesktopPlatform } from '@/platform/current'
import { parseAudioName, pickSidecarImage, pickSidecarLrc } from '@/utils/dav-media'
import type { WebDAVDirEntry } from '@/utils/webdav'

export type DavAudioCoverKind = 'embedded' | 'sidecar' | 'online'

export interface DavAudioInfo {
  /** pending = 还在刮；ready = 至少命中一层；fallback = 只有文件名兜底 */
  state: 'pending' | 'ready' | 'fallback'
  title: string
  artist: string
  album: string
  duration: number
  coverUrl?: string
  coverKind?: DavAudioCoverKind
  /** sidecar 封面的远端路径：跨目录命中缓存时按当前账号重建代理 URL（带 token） */
  coverHref?: string
  lyricText?: string
  lyricTranslation?: string
  lyricYrc?: string
}

export interface DavAudioContext {
  folderName: string
  accountName: string
}

type NetworkRequest = (options: HttpRequestOptions) => Promise<{ data: any, statusCode: number }>

export interface DavAudioDeps {
  proxyUrl: (fullPath: string) => string
  network?: NetworkRequest
  search?: (keyword: string) => Promise<MusicSong[]>
  fetchLyrics?: (song: MusicSong) => Promise<LyricData>
  imageUrl?: (url: string) => string
  cacheKeyOf?: (href: string) => string
}

interface AudioJob {
  entry: WebDAVDirEntry
  siblings: WebDAVDirEntry[]
  ctx: DavAudioContext
}

interface CacheEntry {
  info: DavAudioInfo
  at: number
}

const PREFIX_BYTES = 2 * 1024 * 1024
const TAG_TIMEOUT_MS = 8000
const ONLINE_TIMEOUT_MS = 10000
const BYTE_CONCURRENCY = 2
const ONLINE_CONCURRENCY = 2
/** 大目录只给前若干首做联网刮削：其余仍读标签/sidecar，避免一次开目录打爆音乐接口 */
const ONLINE_LIMIT = 40
const CACHE_LIMIT = 300
const FALLBACK_TTL_MS = 5 * 60_000

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      () => { clearTimeout(timer); resolve(undefined) },
    )
  })
}

function extensionOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i).toLowerCase() : ''
}

const MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg', '.ape': 'audio/x-ape', '.wma': 'audio/x-ms-wma',
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  // Electron IPC 把 arraybuffer 序列化成 base64（见 api/http.ts:103）
  if (typeof data === 'string') {
    try { return base64ToBytes(data) } catch { return null }
  }
  return null
}

function mimeOf(name: string): string {
  return MIME_BY_EXT[extensionOf(name)] || 'application/octet-stream'
}

export function useDavAudioMeta(deps: DavAudioDeps): {
  infos: Map<string, DavAudioInfo>
  request: (entry: WebDAVDirEntry, siblings: WebDAVDirEntry[], ctx: DavAudioContext) => void
  requestAll: (entries: WebDAVDirEntry[], siblings: WebDAVDirEntry[], ctx: DavAudioContext) => void
  ready: (entry: WebDAVDirEntry, timeoutMs?: number) => Promise<DavAudioInfo | undefined>
  markImageFailed: (href: string) => void
  reset: () => void
  clearCache: () => void
} {
  const infos = reactive(new Map<string, DavAudioInfo>())
  const meta = new Map<string, AudioJob>()
  const byteQueue: string[] = []
  const onlineQueue: string[] = []
  const cache = new Map<string, CacheEntry>()
  /** 内嵌封面产生的 blob URL：cache 清空时统一回收，避免长会话内存膨胀 */
  const blobs = new Set<string>()
  const waiters = new Map<string, Set<(info: DavAudioInfo | undefined) => void>>()
  let byteActive = 0
  let onlineActive = 0
  let onlineCount = 0
  let generation = 0

  // size 是 PROPFIND 提供的唯一版本信号：文件被替换后即便 href 相同也要重新刮
  const cacheKey = (href: string) => `${deps.cacheKeyOf?.(href) ?? href}:${meta.get(href)?.entry.size ?? 0}`

  const cacheGet = (href: string): DavAudioInfo | undefined => {
    const key = cacheKey(href)
    const hit = cache.get(key)
    if (!hit) return undefined
    if (hit.info.state === 'pending') { cache.delete(key); return undefined }
    if (hit.info.state === 'fallback' && Date.now() - hit.at > FALLBACK_TTL_MS) {
      cache.delete(key)
      return undefined
    }
    cache.delete(key)
    cache.set(key, hit)
    return hit.info
  }

  const cacheSet = (href: string, info: DavAudioInfo) => {
    const key = cacheKey(href)
    cache.delete(key)
    cache.set(key, { info, at: Date.now() })
    while (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
    }
  }

  const notify = (href: string, info: DavAudioInfo | undefined) => {
    const set = waiters.get(href)
    if (!set) return
    waiters.delete(href)
    for (const cb of set) cb(info)
  }

  const patch = (href: string, value: Partial<DavAudioInfo>) => {
    const current = infos.get(href)
    if (!current) return
    const next = { ...current, ...value }
    infos.set(href, next)
    if (next.state !== 'pending') {
      cacheSet(href, next)
      notify(href, next)
    }
  }

  const basicInfo = (job: AudioJob): DavAudioInfo => {
    const parsed = parseAudioName(job.entry.name)
    return {
      state: 'pending',
      title: parsed.title,
      artist: parsed.artist || job.ctx.folderName || 'WebDAV',
      album: job.ctx.accountName || 'WebDAV',
      duration: 0,
    }
  }

  const requestNetwork = (options: HttpRequestOptions) => {
    const request = deps.network ?? ((opts: HttpRequestOptions) => getDesktopPlatform().network.request(opts))
    return request(options)
  }

  const readPrefix = async (href: string): Promise<Uint8Array | null> => {
    try {
      const res = await withTimeout(requestNetwork({
        url: deps.proxyUrl(href),
        headers: { Range: `bytes=0-${PREFIX_BYTES - 1}` },
        responseType: 'arraybuffer',
        timeout: TAG_TIMEOUT_MS,
        maxBodyBytes: PREFIX_BYTES,
      }), TAG_TIMEOUT_MS + 1000)
      if (!res || (res.statusCode !== 200 && res.statusCode !== 206)) return null
      return toBytes(res.data)
    }
    catch { return null }
  }

  const readSidecarText = async (href: string): Promise<string> => {
    try {
      const res = await withTimeout(requestNetwork({
        url: deps.proxyUrl(href), responseType: 'text', timeout: TAG_TIMEOUT_MS,
      }), TAG_TIMEOUT_MS + 1000)
      if (!res || res.statusCode < 200 || res.statusCode >= 300 || typeof res.data !== 'string') return ''
      return res.data
    }
    catch { return '' }
  }

  /** 在线补封面/歌词：先把标签或文件名得到的信息包装成 MusicSong，再走现有适配器与匹配器。 */
  const enrichOnline = async (href: string) => {
    let current = infos.get(href)
    const job = meta.get(href)
    if (!current || !job) return
    const candidate: MusicSong = {
      id: `dav:${href}`,
      title: current.title,
      artist: current.artist,
      album: current.album,
      cover: '',
      duration: current.duration || 0,
      source: 'webdav',
    }
    const keyword = buildSearchKeyword(candidate)
    if (!keyword) return
    const search = deps.search ?? ((kw: string) => crossSourceSearchPage(kw, 1).then(r => r.songs))
    const candidates = await withTimeout(search(keyword), ONLINE_TIMEOUT_MS)
    if (!candidates?.length) return
    current = infos.get(href)
    if (!current) return
    const matched = matchSong(candidates, candidate, true) || matchSong(candidates, candidate, false)
    if (!matched) return
    const next: Partial<DavAudioInfo> = { state: 'ready' }
    if (!current.coverUrl && matched.cover) {
      const toImageUrl = deps.imageUrl ?? ((url: string) => {
        try { return getAppPlatform().imageUrl(url) } catch { return url }
      })
      next.coverUrl = toImageUrl(matched.cover)
      next.coverKind = 'online'
      next.coverHref = undefined
    }
    if (!current.lyricText) {
      const fetch = deps.fetchLyrics ?? fetchLyricsWithFallback
      const lyric = await withTimeout(fetch(matched), ONLINE_TIMEOUT_MS)
      if (lyric?.rawLrc || lyric?.yrc) {
        next.lyricText = lyric.rawLrc
        next.lyricTranslation = lyric.translation
        next.lyricYrc = lyric.yrc
      }
    }
    patch(href, next)
  }

  const pumpOnline = () => {
    while (onlineActive < ONLINE_CONCURRENCY && onlineQueue.length) {
      const href = onlineQueue.shift()!
      if (!infos.has(href) || !meta.has(href)) continue
      const jobGeneration = generation
      onlineActive++
      void enrichOnline(href)
        .catch(() => {})
        .finally(() => {
          onlineActive--
          if (jobGeneration === generation) pumpOnline()
        })
    }
  }

  const enqueueOnline = (href: string) => {
    if (onlineCount >= ONLINE_LIMIT || onlineQueue.includes(href)) return
    onlineCount++
    onlineQueue.push(href)
    pumpOnline()
  }

  const pumpBytes = () => {
    while (byteActive < BYTE_CONCURRENCY && byteQueue.length) {
      const href = byteQueue.shift()!
      const job = meta.get(href)
      if (!job || !infos.has(href)) continue
      const jobGeneration = generation
      byteActive++
      void (async () => {
        const bytes = await readPrefix(job.entry.href)
        if (jobGeneration !== generation || !infos.has(href) || !bytes) return
        let parsed: Awaited<ReturnType<parseBufferLazy>> | undefined
        try {
          const mm = await import('music-metadata')
          parsed = await withTimeout(mm.parseBuffer(bytes, {
            mimeType: mimeOf(job.entry.name),
            size: job.entry.size,
          } as any), TAG_TIMEOUT_MS)
        }
        catch { parsed = undefined }
        if (jobGeneration !== generation || !infos.has(href)) return
        const current = infos.get(href)!
        const common = parsed?.common
        const next: Partial<DavAudioInfo> = { state: 'ready' }

        if (common?.title) next.title = common.title
        if (common?.artist) next.artist = common.artist
        if (common?.album) next.album = common.album
        if (parsed?.format.duration && Number.isFinite(parsed.format.duration)) {
          next.duration = Math.round(parsed.format.duration)
        }
        const picture = common?.picture?.[0]
        if (picture?.data?.length) {
          try {
            const url = URL.createObjectURL(new Blob([picture.data as Uint8Array], { type: picture.format || 'image/jpeg' }))
            blobs.add(url)
            next.coverUrl = url
            next.coverKind = 'embedded'
            next.coverHref = undefined
          }
          catch { /* Blob/objectURL 不可用时落回 sidecar */ }
        }
        const embeddedLrc = common?.lyrics?.[0]?.text
        if (embeddedLrc?.trim()) next.lyricText = embeddedLrc

        // 标签没给全的部分再用同目录文件补齐
        const sidecarLrc = pickSidecarLrc(job.entry.name, job.siblings)
        if (!next.lyricText && sidecarLrc) {
          const text = await readSidecarText(sidecarLrc.href)
          if (text.trim()) next.lyricText = text
        }
        if (jobGeneration !== generation || !infos.has(href)) return
        const sidecarImage = pickSidecarImage(job.entry.name, job.siblings)
        if (!next.coverUrl && sidecarImage) {
          next.coverUrl = deps.proxyUrl(sidecarImage.href)
          next.coverKind = 'sidecar'
          next.coverHref = sidecarImage.href
        }
        patch(href, next)
        const info = infos.get(href)
        // 标签 + sidecar 已经齐全时不必再打音乐接口
        if (!info?.coverUrl || !info.lyricText) enqueueOnline(href)
      })()
        .catch(() => {
          if (jobGeneration === generation) patch(href, { state: 'fallback' })
        })
        .finally(() => {
          byteActive--
          if (jobGeneration === generation) pumpBytes()
        })
    }
  }

  const request = (entry: WebDAVDirEntry, siblings: WebDAVDirEntry[], ctx: DavAudioContext) => {
    const href = entry.href
    if (infos.has(href)) return
    meta.set(href, { entry, siblings, ctx })
    const hit = cacheGet(href)
    if (hit) {
      infos.set(href, {
        ...hit,
        // sidecar 走本机代理，地址带会话 token：缓存命中必须按当前账号重建
        coverUrl: hit.coverHref ? deps.proxyUrl(hit.coverHref) : hit.coverUrl,
      })
      return
    }
    infos.set(href, basicInfo({ entry, siblings, ctx }))
    byteQueue.push(href)
    pumpBytes()
  }

  const requestAll = (entries: WebDAVDirEntry[], siblings: WebDAVDirEntry[], ctx: DavAudioContext) => {
    for (const entry of entries) request(entry, siblings, ctx)
  }

  const ready = (entry: WebDAVDirEntry, timeoutMs = 1200): Promise<DavAudioInfo | undefined> => {
    const href = entry.href
    const current = infos.get(href)
    if (!current || current.state !== 'pending') return Promise.resolve(current)
    return new Promise((resolve) => {
      let done = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (info: DavAudioInfo | undefined) => {
        if (done) return
        done = true
        if (timer) clearTimeout(timer)
        resolve(info)
      }
      const set = waiters.get(href) ?? new Set()
      set.add(finish)
      waiters.set(href, set)
      timer = setTimeout(() => {
        waiters.get(href)?.delete(finish)
        finish(infos.get(href))
      }, timeoutMs)
    })
  }

  const markImageFailed = (href: string) => {
    const info = infos.get(href)
    if (!info?.coverUrl) return
    if (info.coverKind === 'online') {
      patch(href, { coverUrl: undefined, coverKind: undefined, coverHref: undefined })
      return
    }
    // 内嵌图损坏 / sidecar 404：改走在线封面（already queued 时也只补一次）
    patch(href, { coverUrl: undefined, coverKind: undefined, coverHref: undefined })
    enqueueOnline(href)
  }

  const reset = () => {
    generation++
    infos.clear()
    meta.clear()
    byteQueue.length = 0
    onlineQueue.length = 0
    for (const set of waiters.values()) for (const cb of set) cb(undefined)
    waiters.clear()
    onlineCount = 0
    // 跨目录缓存保留：切回来直接命中，不重复读字节/打接口
  }

  const clearCache = () => {
    cache.clear()
    for (const url of blobs) {
      try { URL.revokeObjectURL(url) } catch { /* noop */ }
    }
    blobs.clear()
  }

  return { infos, request, requestAll, ready, markImageFailed, reset, clearCache }
}

/** 仅用于推导 parsed 的类型；真正 import 在 pumpBytes 内懒加载。 */
type parseBufferLazy = (buffer: Uint8Array, fileInfo?: any, options?: any) => Promise<{
  common: { title?: string, artist?: string, album?: string, picture?: Array<{ data: Uint8Array, format?: string }>, lyrics?: Array<{ text?: string }> }
  format: { duration?: number }
}>
