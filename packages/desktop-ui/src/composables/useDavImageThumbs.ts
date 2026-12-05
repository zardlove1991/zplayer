// WebDAV 图片缩略图管线：视口触发 → 并发受限拉取 → 降采样 → 会话内 LRU 缓存。
//
// 为什么不用 <img src=原图>：NAS 上的照片动辄 4000×3000、几 MB，直接当 150px 缩略图用，
// 每次进目录都要全量重下 + 主线程解码几十张大图。这里只拉一次字节、降采样成小图并缓存，
// 原图只在点开全屏预览时才用。
import { reactive } from 'vue'
import { base64ToBytes } from '@zplayer/shared/core'
import type { HttpRequestOptions } from '@zplayer/shared/core'
import { getDesktopPlatform } from '@/platform/current'

export interface DavImageThumb {
  /** pending = 排队/拉取中；ready = 有缩略图；failed = 拉不到/解不了，调用方回退原图 */
  state: 'pending' | 'ready' | 'failed'
  url?: string
}

export interface DavImageThumbsDeps {
  proxyUrl: (href: string) => string
  network?: (options: HttpRequestOptions) => Promise<{ data: any, statusCode: number }>
  /** 缓存键（默认 href）。账号相关时要带账号 id，避免不同账号串图 */
  cacheKeyOf?: (href: string) => string
  /** 缩略图最长边（像素） */
  maxSide?: number
  /** 超过这个体积不走管线：让 <img> 直接按原图加载（超大图降采样没有意义） */
  maxBytes?: number
  /** 解码/缩放实现（测试注入；默认 createImageBitmap + canvas） */
  resize?: (blob: Blob, maxSide: number) => Promise<Blob | null>
}

const CONCURRENCY = 4
const CACHE_LIMIT = 400
const TIMEOUT_MS = 15000
const DEFAULT_MAX_SIDE = 320
const DEFAULT_MAX_BYTES = 24 * 1024 * 1024

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  // Electron IPC 把 arraybuffer 序列化成 base64（见 api/http.ts）
  if (typeof data === 'string') {
    try { return base64ToBytes(data) } catch { return null }
  }
  return null
}

/** 默认降采样：createImageBitmap 解码在主线程外，画到小 canvas 再编码成 JPEG */
async function defaultResize(blob: Blob, maxSide: number): Promise<Blob | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null
  const bitmap = await createImageBitmap(blob)
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0, width, height)
    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(result => resolve(result), 'image/jpeg', 0.82)
    })
  }
  finally {
    bitmap.close?.()
  }
}

export function useDavImageThumbs(deps: DavImageThumbsDeps) {
  const thumbs = reactive(new Map<string, DavImageThumb>())
  /** key → objectURL（LRU；淘汰时 revoke，避免长会话内存膨胀） */
  const cache = new Map<string, string>()
  const queue: string[] = []
  const jobs = new Map<string, { href: string, size: number }>()
  let active = 0
  let generation = 0

  const maxSide = deps.maxSide ?? DEFAULT_MAX_SIDE
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_BYTES
  // size 是 PROPFIND 提供的唯一版本信号：文件被替换后即便 href 相同也要重新生成
  const cacheKey = (href: string, size: number) => `${deps.cacheKeyOf?.(href) ?? href}:${size}`

  const request = (href: string, size = 0) => {
    if (thumbs.has(href)) return
    const hit = cache.get(cacheKey(href, size))
    if (hit) {
      thumbs.set(href, { state: 'ready', url: hit })
      return
    }
    // 超大图不降采样：直接判失败，调用方回退原图（浏览器自己按需解码）
    if (size > maxBytes) {
      thumbs.set(href, { state: 'failed' })
      return
    }
    jobs.set(href, { href, size })
    thumbs.set(href, { state: 'pending' })
    queue.push(href)
    pump()
  }

  const pump = () => {
    while (active < CONCURRENCY && queue.length) {
      const href = queue.shift()!
      const job = jobs.get(href)
      if (!job || !thumbs.has(href)) continue
      const jobGeneration = generation
      active++
      void (async () => {
        const request = deps.network ?? ((opts: HttpRequestOptions) => getDesktopPlatform().network.request(opts))
        const res = await request({
          url: deps.proxyUrl(job.href),
          responseType: 'arraybuffer',
          timeout: TIMEOUT_MS,
          maxBodyBytes: maxBytes,
        })
        if (jobGeneration !== generation || !thumbs.has(href)) return
        if (res.statusCode !== 200 && res.statusCode !== 206) throw new Error(`thumb http ${res.statusCode}`)
        const bytes = toBytes(res.data)
        if (!bytes?.length) throw new Error('thumb empty')
        const source = new Blob([bytes as Uint8Array], { type: 'image/jpeg' })
        const resize = deps.resize ?? defaultResize
        const small = await resize(source, maxSide)
        if (jobGeneration !== generation || !thumbs.has(href)) return
        if (!small) throw new Error('thumb resize failed')
        const url = URL.createObjectURL(small)
        const key = cacheKey(job.href, job.size)
        cache.set(key, url)
        while (cache.size > CACHE_LIMIT) {
          const oldest = cache.keys().next().value
          if (oldest === undefined) break
          const stale = cache.get(oldest)
          if (stale) {
            try { URL.revokeObjectURL(stale) } catch { /* noop */ }
          }
          cache.delete(oldest)
        }
        thumbs.set(href, { state: 'ready', url })
      })()
        .catch(() => {
          if (jobGeneration === generation) thumbs.set(href, { state: 'failed' })
        })
        .finally(() => {
          jobs.delete(href)
          active--
          if (jobGeneration === generation) pump()
        })
    }
  }

  /** 缩略图加载失败（缓存的 objectURL 失效等）：清缓存让下次重新生成 */
  const markFailed = (href: string) => {
    for (const [key, url] of cache) {
      if (url === thumbs.get(href)?.url) {
        try { URL.revokeObjectURL(url) } catch { /* noop */ }
        cache.delete(key)
      }
    }
    thumbs.set(href, { state: 'failed' })
  }

  const reset = () => {
    generation++
    thumbs.clear()
    jobs.clear()
    queue.length = 0
    // 跨目录缓存保留：切回来直接命中，不再拉字节
  }

  const clearCache = () => {
    for (const url of cache.values()) {
      try { URL.revokeObjectURL(url) } catch { /* noop */ }
    }
    cache.clear()
  }

  return { thumbs, request, markFailed, reset, clearCache }
}
