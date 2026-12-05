// WebDAV 文件夹封面：目录名通常是歌手名，按名字从音乐平台搜歌手头像做封面。
// 镜像 useDavAudioMeta / useDavMediaWall 的 generation / LRU / 并发骨架；
// 搜不到 / 网络失败都静默降级为文件夹图标，绝不阻塞浏览。
import { reactive } from 'vue'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import { searchArtists } from '@zplayer/shared/music'
import type { MusicArtist } from '@zplayer/shared/music'
import type { WebDAVDirEntry } from '@/utils/webdav'

export interface DavFolderCoverInfo {
  /** pending = 正在搜；ready = 有头像；none = 搜不到/失败，显示文件夹图标 */
  state: 'pending' | 'ready' | 'none'
  url?: string
}

export interface DavFolderCoverDeps {
  search?: (name: string) => Promise<MusicArtist[]>
  imageUrl?: (url: string) => string
  cacheKeyOf?: (href: string) => string
}

const SEARCH_TIMEOUT_MS = 8000
const CONCURRENCY = 2
const CACHE_LIMIT = 200

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      () => { clearTimeout(timer); resolve(undefined) },
    )
  })
}

function normalize(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** 多歌手目录名（周华健_齐豫 / 王力宏&齐豫）拆成候选名，按出现顺序取第一个命中的 */
function artistCandidates(name: string): string[] {
  const normalized = normalize(name)
  const parts = normalized
    .split(/[_&+＋、,，/]|\s+vs\.?\s+|\s+[-–—]\s+|\s+/i)
    .map(part => part.trim())
    .filter(Boolean)
  return [...new Set([normalized, ...parts])]
}

/** 只差一个字/一个插入删除：徐小薇 → 徐薇。短名字与多候选都不走，避免挂错照片 */
function withinOneEdit(a: string, b: string): boolean {
  if (a.length < 2 || b.length < 2 || Math.abs(a.length - b.length) > 1) return false
  if (a === b) return true
  const [long, short] = a.length >= b.length ? [a, b] : [b, a]
  if (long.length === short.length) {
    let diff = 0
    for (let i = 0; i < long.length; i++) if (long[i] !== short[i]) diff++
    return diff === 1
  }
  let i = 0
  let j = 0
  let skipped = false
  while (i < long.length && j < short.length) {
    if (long[i] === short[j]) { i++; j++ }
    else if (skipped) return false
    else { skipped = true; i++ }
  }
  return true
}

function pickArtist(artists: MusicArtist[], name: string): MusicArtist | undefined {
  const candidates = artistCandidates(name)
  for (const candidate of candidates) {
    const exact = artists.find(a => normalize(a.name) === candidate)
    if (exact?.avatar) return exact
  }
  // 近名兜底：只有搜到唯一一个歌手时才认（「精选」这类分类会搜出几十个，直接拒掉）
  if (artists.length === 1 && artists[0].avatar
    && candidates.some(candidate => withinOneEdit(normalize(artists[0].name), candidate))) {
    return artists[0]
  }
  return undefined
}

export function useDavFolderCover(deps: DavFolderCoverDeps = {}) {
  const covers = reactive(new Map<string, DavFolderCoverInfo>())
  const names = new Map<string, string>()
  const queue: string[] = []
  /** null 也入缓存：搜不到/加载失败的目录不要每次进目录都重搜 */
  const cache = new Map<string, string | null>()
  let active = 0
  let generation = 0

  const cacheKey = (href: string) => `${deps.cacheKeyOf?.(href) ?? href}|${normalize(names.get(href) || '')}`

  const toImageUrl = (url: string): string => {
    if (!url) return ''
    if (deps.imageUrl) return deps.imageUrl(url)
    try { return getAppPlatform().imageUrl(url) } catch { return url }
  }

  const pump = () => {
    while (active < CONCURRENCY && queue.length) {
      const href = queue.shift()!
      const name = names.get(href)
      if (!name || !covers.has(href)) continue
      const jobGeneration = generation
      active++
      void (async () => {
        const key = cacheKey(href)
        let url = cache.get(key)
        if (url === undefined) {
          const search = deps.search ?? ((kw: string) => searchArtists(kw))
          // 整名搜不到时按拆分候选重搜（周华健_齐豫 整名 artistCount=0，拆开两个都有）
          let pick: MusicArtist | undefined
          for (const keyword of artistCandidates(name)) {
            if (jobGeneration !== generation || !covers.has(href)) return
            const artists = await withTimeout(search(keyword), SEARCH_TIMEOUT_MS)
            if (jobGeneration !== generation || !covers.has(href)) return
            // 同名优先 → 多歌手拆分 → 唯一近名兜底；分类目录搜出一堆结果时一律不认
            pick = artists ? pickArtist(artists, name) : undefined
            if (pick || artists?.length) break
          }
          url = pick?.avatar ? toImageUrl(pick.avatar) : null
          while (cache.size >= CACHE_LIMIT) {
            const oldest = cache.keys().next().value
            if (oldest === undefined) break
            cache.delete(oldest)
          }
          cache.set(key, url)
        }
        if (jobGeneration !== generation || !covers.has(href)) return
        covers.set(href, url ? { state: 'ready', url } : { state: 'none' })
      })()
        .catch(() => {
          if (jobGeneration === generation) covers.set(href, { state: 'none' })
        })
        .finally(() => {
          active--
          if (jobGeneration === generation) pump()
        })
    }
  }

  const request = (href: string, name: string) => {
    if (!name || covers.has(href)) return
    names.set(href, name)
    const hit = cache.get(cacheKey(href))
    if (hit !== undefined) {
      covers.set(href, hit ? { state: 'ready', url: hit } : { state: 'none' })
      return
    }
    covers.set(href, { state: 'pending' })
    queue.push(href)
    pump()
  }

  const requestAll = (entries: WebDAVDirEntry[]) => {
    for (const entry of entries) if (entry.isDir) request(entry.href, entry.name)
  }

  const markFailed = (href: string) => {
    cache.set(cacheKey(href), null)
    covers.set(href, { state: 'none' })
  }

  const reset = () => {
    generation++
    covers.clear()
    names.clear()
    queue.length = 0
    // 跨目录缓存保留：切回来直接命中，不重复打音乐接口
  }

  const clearCache = () => cache.clear()

  return { covers, request, requestAll, markFailed, reset, clearCache }
}
