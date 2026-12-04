// WebDAV 媒体墙的每卡取图状态机：sidecar → TMDB 海报 → 首帧 → 图标。
// 所有异步结果都绑定一个 generation，reset（换目录/切 tab）后迟到结果直接丢弃。
import { reactive } from 'vue'
import { extractVideoFrame } from '@/utils/dav-frame'
import { isThumbableVideo, parseMediaName, pickSidecarImage } from '@/utils/dav-media'
import type { WebDAVDirEntry } from '@/utils/webdav'

export type WallImageKind = 'sidecar' | 'poster' | 'frame'

export interface WallMediaInfo {
  state: 'pending' | 'ready' | 'icon'
  imageUrl?: string
  imageKind?: WallImageKind
  year?: string
  vote?: number
}

export interface MediaWallDeps {
  proxyUrl: (fullPath: string) => string
  getApiKey: () => string
  tmdb?: (key: string, title: string, year?: string) => Promise<{ posterUrl?: string; year?: string; voteAverage?: number } | null>
  extractFrame?: (src: string) => Promise<string | null>
}

const TMDB_CONCURRENCY = 2
const FRAME_CONCURRENCY = 1

interface MediaMeta {
  video: WebDAVDirEntry
  title: string
  year?: string
}

export function useDavMediaWall(deps: MediaWallDeps): {
  infos: Map<string, WallMediaInfo>
  request: (video: WebDAVDirEntry, siblings: WebDAVDirEntry[]) => void
  markImageFailed: (href: string) => void
  reset: () => void
} {
  const infos = reactive(new Map<string, WallMediaInfo>())
  const meta = new Map<string, MediaMeta>()
  const tmdbQueue: string[] = []
  const frameQueue: string[] = []
  let tmdbActive = 0
  let frameActive = 0
  let generation = 0

  const patch = (href: string, value: Partial<WallMediaInfo>) => {
    const current = infos.get(href)
    if (!current) return
    infos.set(href, { ...current, ...value })
  }

  const icon = (href: string) => patch(href, { state: 'icon', imageUrl: undefined, imageKind: undefined })

  const enqueueFrameOrIcon = (href: string) => {
    const item = meta.get(href)
    if (!item) return
    if (isThumbableVideo(item.video.name)) {
      if (!frameQueue.includes(href)) frameQueue.push(href)
      pumpFrame()
      return
    }
    icon(href)
  }

  const applyTmdb = (href: string, result: { posterUrl?: string; year?: string; voteAverage?: number } | null) => {
    if (!infos.has(href)) return
    if (result?.posterUrl) {
      const imageUrl = result.posterUrl.replace('/w185', '/w342')
      patch(href, {
        state: 'ready',
        imageUrl,
        imageKind: 'poster',
        year: result.year ?? infos.get(href)?.year,
        vote: result.voteAverage,
      })
      return
    }
    enqueueFrameOrIcon(href)
  }

  const pumpTmdb = () => {
    while (tmdbActive < TMDB_CONCURRENCY && tmdbQueue.length) {
      const href = tmdbQueue.shift()!
      const item = meta.get(href)
      if (!item || !infos.has(href)) continue
      const key = deps.getApiKey()
      if (!key || !deps.tmdb) {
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
        enqueueFrameOrIcon(href)
        continue
      }
      pending
        .then((result) => {
          if (jobGeneration !== generation) return
          applyTmdb(href, result)
        })
        .catch(() => {
          if (jobGeneration !== generation) return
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
          if (url) patch(href, { state: 'ready', imageUrl: url, imageKind: 'frame' })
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

  const request = (video: WebDAVDirEntry, siblings: WebDAVDirEntry[]) => {
    const href = video.href
    if (infos.has(href)) return

    const parsed = parseMediaName(video.name)
    meta.set(href, { video, title: parsed.title, year: parsed.year })

    const sidecar = pickSidecarImage(video.name, siblings)
    if (sidecar) {
      infos.set(href, {
        state: 'ready',
        imageUrl: deps.proxyUrl(sidecar.href),
        imageKind: 'sidecar',
        year: parsed.year,
      })
      return
    }

    infos.set(href, { state: 'pending', year: parsed.year })
    if (deps.getApiKey() && deps.tmdb) {
      if (!tmdbQueue.includes(href)) tmdbQueue.push(href)
      pumpTmdb()
    }
    else {
      enqueueFrameOrIcon(href)
    }
  }

  const markImageFailed = (href: string) => {
    const info = infos.get(href)
    if (!info || info.state === 'icon') return
    if (info.imageKind === 'poster') {
      enqueueFrameOrIcon(href)
      return
    }
    // sidecar 失败后仍按优先级尝试 TMDB，其次抽帧
    if (info.imageKind === 'sidecar' && deps.getApiKey() && deps.tmdb) {
      patch(href, { state: 'pending', imageUrl: undefined, imageKind: undefined })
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
    tmdbQueue.length = 0
    frameQueue.length = 0
  }

  return { infos, request, markImageFailed, reset }
}