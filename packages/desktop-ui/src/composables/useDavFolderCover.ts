// WebDAV 文件夹封面：目录名通常是歌手名或专辑名，按名字联网取图。
// 镜像 useDavAudioMeta / useDavMediaWall 的 generation / LRU / 并发骨架；
// 搜不到 / 网络失败都静默降级为文件夹图标，绝不阻塞浏览。
import { reactive } from 'vue'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import { crossSourceSearchPage, searchArtists } from '@zplayer/shared/music'
import type { MusicArtist, MusicSong } from '@zplayer/shared/music'
import type { WebDAVDirEntry } from '@/utils/webdav'

export interface DavFolderCoverInfo {
  /** pending = 正在搜；ready = 有图；none = 搜不到/失败，显示文件夹图标 */
  state: 'pending' | 'ready' | 'none'
  url?: string
}

export interface DavFolderCoverDeps {
  search?: (name: string) => Promise<MusicArtist[]>
  searchSongs?: (keyword: string) => Promise<MusicSong[]>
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
  const trimmed = name.trim()
  const parts = trimmed
    .split(/[_&+＋、,，/]|\s+vs\.?\s+|\s+[-–—]\s+|\s+/i)
    .map(part => part.trim())
    .filter(Boolean)
  return [...new Set([trimmed, ...parts])]
}

/** 只差一个字/一个插入删除：徐小薇 → 徐薇。短名字不走，避免挂错照片 */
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

/** 锚定关系：相等 / 前缀 / 后缀。不用 includes —— 否则「精选」会命中「快歌音乐精选」 */
function anchored(candidate: string, keyword: string): boolean {
  return candidate === keyword || candidate.startsWith(keyword) || candidate.endsWith(keyword)
}

function hasLatin(text: string): boolean {
  return /[a-z]/.test(text)
}

function namesOf(artist: MusicArtist): string[] {
  return [artist.name, ...(artist.alias ?? [])].map(normalize).filter(Boolean)
}

/**
 * 选歌手。网易云自己的相关性排序把正主放在第 1（Tank吕建忠 排在外国歌手 Tank 前面，
 * 周杰伦排在山寨号 Jay 前面），所以英文/简写名按平台顺序取第一个「名字或别名锚定命中」的；
 * 纯中文名保持严格同名 + 近名兜底，避免「精选」「华语」这类分类目录挂上无关头像。
 */
function pickArtist(artists: MusicArtist[], name: string): MusicArtist | undefined {
  const candidates = artistCandidates(name).map(normalize).filter(c => c.length >= 2)
  if (!candidates.length) return undefined
  const usable = artists.filter(a => a.avatar)

  if (candidates.some(hasLatin)) {
    for (const artist of usable) {
      if (namesOf(artist).some(n => candidates.some(c => anchored(n, c)))) return artist
    }
    return undefined
  }

  for (const candidate of candidates) {
    const exact = usable.find(a => namesOf(a).includes(candidate))
    if (exact) return exact
  }
  // 近名兜底只在「只搜到一个歌手」时认：多候选时近名太容易撞上无关歌手
  if (usable.length === 1 && namesOf(usable[0]).some(n => candidates.some(c => withinOneEdit(n, c)))) {
    return usable[0]
  }
  return undefined
}

/** 专辑目录：01.Jay.2000-11-07 / 02.范特西.2001-09-14 / 03.八度空间 → 专辑名 */
const ALBUM_FOLDER_RE = /^\s*\d{1,3}\s*[.\-_]\s*(.+?)(?:\s*[.\-_]\s*\d{4}[.\-/]\s*\d{1,2}[.\-/]\s*\d{1,2})?\s*$/

function albumTitleOf(name: string): string | undefined {
  const title = name.match(ALBUM_FOLDER_RE)?.[1]?.trim()
  return title && title.length >= 2 ? title : undefined
}

/** 专辑封面：优先专辑名完全一致的歌曲，其次互相包含（专辑名带副标题时） */
function pickAlbumCover(songs: MusicSong[], title: string): string {
  const needle = normalize(title)
  const usable = songs.filter(s => s.cover)
  const exact = usable.find(s => normalize(s.album) === needle)
  if (exact) return exact.cover
  const loose = usable.find((s) => {
    const album = normalize(s.album)
    return album.length >= 2 && (album.includes(needle) || needle.includes(album))
  })
  return loose?.cover || ''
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
          const album = albumTitleOf(name)
          const query = album ?? name
          let found = ''
          // 1) 专辑目录：按专辑名搜歌曲，取专辑封面（比歌手头像更贴切，15 张专辑各不相同）
          if (album) {
            const searchSongs = deps.searchSongs
              ?? ((kw: string) => crossSourceSearchPage(kw, 1).then(r => r.songs))
            const songs = await withTimeout(searchSongs(album), SEARCH_TIMEOUT_MS)
            if (jobGeneration !== generation || !covers.has(href)) return
            found = songs ? pickAlbumCover(songs, album) : ''
          }
          // 2) 歌手目录：整名搜不到时按拆分候选重搜（周华健_齐豫 整名 artistCount=0）
          if (!found) {
            const search = deps.search ?? ((kw: string) => searchArtists(kw))
            let pick: MusicArtist | undefined
            for (const keyword of artistCandidates(query)) {
              if (jobGeneration !== generation || !covers.has(href)) return
              const artists = await withTimeout(search(keyword), SEARCH_TIMEOUT_MS)
              if (jobGeneration !== generation || !covers.has(href)) return
              pick = artists ? pickArtist(artists, query) : undefined
              if (pick || artists?.length) break
            }
            found = pick?.avatar || ''
          }
          url = found ? toImageUrl(found) : null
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
