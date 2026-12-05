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
  return name.trim().toLowerCase().replace(/[\s_]+/g, ' ')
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
          const artists = await withTimeout(search(name), SEARCH_TIMEOUT_MS)
          if (jobGeneration !== generation || !covers.has(href)) return
          // 只认同名歌手：文件夹名可能是「普通话」「精选」这类分类，
          // 模糊命中（哪怕只搜到一个结果）会挂错照片，宁缺毋滥
          const needle = normalize(name)
          const pick = artists?.find(a => normalize(a.name) === needle)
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
