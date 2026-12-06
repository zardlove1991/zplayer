// WebDAV 空目录探测：递归确认目录内是否有视频，限深、限次、可取消。
// 判定必须是 fail-open：只有「深度/预算内完整枚举且无视频」才返回 none，
// 任何不确定（深度截断、预算耗尽、出错、取消）都是 unknown（保留显示）。
import { pickFolderInsideCover } from './dav-media'
import { WEBDAV_AUDIO_EXTENSIONS, WEBDAV_VIDEO_EXTENSIONS } from './webdav'

export type DavVideoState = 'has' | 'none' | 'unknown'
/** 目录内容类型：决定封面走 TMDB 海报还是音乐歌手头像 */
export type DavDirKind = 'video' | 'audio' | 'mixed' | 'none' | 'unknown'

export interface ProbeListEntry { href: string; name: string; isDir: boolean }

export interface VideoProbeOptions {
  list: (path: string) => Promise<ProbeListEntry[]>
  maxDepth?: number       // 3
  perDirBudget?: number   // 12
  totalBudget?: number    // 120
  concurrency?: number    // 3
  isCancelled?: () => boolean
  /** 每个输入目录得出内容类型后回调（递归子目录的内容也计入），第三参是目录一级的 cover.jpg */
  onKind?: (root: string, kind: DavDirKind, coverHref?: string) => void
  /** 目录一级列出后立刻回调内置封面（不等递归探测结束），让卡片尽早出图 */
  onCover?: (root: string, coverHref: string) => void
}

export interface DavProbeCacheEntry { has: boolean | null; kind?: DavDirKind; /** 目录一级内置封面（cover.jpg 等）的相对路径 */ cover?: string; at: number }

// v4：在 v3「有没有可播内容 + 内容类型」基础上记录目录内置封面（cover.jpg），
// 旧结论没有 cover，换 key 让它们重探一次。
export const DAV_PROBE_CACHE_KEY = 'zplayer:dav:dir-videos:v4'
export const PROBE_NONE_TTL_MS = 86_400_000
export const PROBE_UNKNOWN_TTL_MS = 600_000

const MAX_CACHE_ENTRIES = 200

interface RootState {
  result?: DavVideoState
  /** 递归枚举到的视频/音乐内容，用来决定文件夹封面源 */
  hasVideo: boolean
  hasAudio: boolean
  /** 目录一级的内置封面（cover.jpg 等），随「内容类型」一起回给调用方 */
  coverHref?: string
  /** 该输入目录尚未完成的探测任务数（含排队与执行中）。 */
  open: number
  /** 该输入目录已消耗的 PROPFIND 次数。 */
  spent: number
}

interface ProbeTask {
  root: string
  path: string
  /** 输入目录为 0；列出它得到的子目录为 1。 */
  depth: number
}

/** 拼接子目录路径：父路径 + 条目名（条目名即最后一段，避免依赖 href 形态）。 */
function joinPath(parent: string, name: string): string {
  const base = parent.replace(/\/+$/, '')
  const child = name.trim().replace(/^\/+|\/+$/g, '')
  return `${base}/${child}` || '/'
}

/**
 * 子目录路径：优先用条目 href（已归一为相对账号 URL，服务器 displayname 与
 * URL 段不一致时也正确）；href 不是父路径的绝对子路径时才退回按名字拼接。
 */
function childPathOf(parent: string, entry: ProbeListEntry): string {
  const base = parent.replace(/\/+$/, '')
  const href = entry.href.trim().replace(/\/+$/, '')
  if (href.startsWith('/') && href !== base && (base === '' || href.startsWith(`${base}/`))) return href
  return joinPath(parent, entry.name)
}

/** 目录里的可播内容类型：视频/音乐都算（纯曲库目录不能被当成空目录藏掉）。 */
function playableKindOf(entries: ProbeListEntry[]): { video: boolean, audio: boolean } {
  let video = false
  let audio = false
  for (const entry of entries) {
    if (entry.isDir) continue
    const i = entry.name.lastIndexOf('.')
    if (i < 0) continue
    const ext = entry.name.slice(i).toLowerCase()
    if (WEBDAV_VIDEO_EXTENSIONS.has(ext)) video = true
    else if (WEBDAV_AUDIO_EXTENSIONS.has(ext)) audio = true
  }
  return { video, audio }
}

export function createVideoProbe(opts: VideoProbeOptions): {
  probe: (dirs: string[]) => Promise<Map<string, DavVideoState>>
} {
  const maxDepth = opts.maxDepth ?? 3
  const perDirBudget = opts.perDirBudget ?? 12
  const totalBudget = opts.totalBudget ?? 120
  const concurrency = Math.max(1, opts.concurrency ?? 3)

  return {
    probe(dirs: string[]): Promise<Map<string, DavVideoState>> {
      return new Promise((resolve) => {
        const states = new Map<string, RootState>()
        const results = new Map<string, DavVideoState>()
        const queue: ProbeTask[] = []
        let spent = 0
        let active = 0
        let settled = false

        for (const dir of dirs) states.set(dir, { open: 0, spent: 0, hasVideo: false, hasAudio: false })

        const finish = (root: string, state: DavVideoState) => {
          if (results.has(root)) return
          results.set(root, state)
          const st = states.get(root)!
          st.result = state
          const kind: DavDirKind = st.hasVideo && st.hasAudio ? 'mixed'
            : st.hasVideo ? 'video'
              : st.hasAudio ? 'audio'
                : state === 'unknown' ? 'unknown' : 'none'
          opts.onKind?.(root, kind, st.coverHref)
        }

        const settle = () => {
          if (settled) return
          settled = true
          for (const dir of dirs) {
            if (results.has(dir)) continue
            finish(dir, opts.isCancelled?.() ? 'unknown' : 'none')
          }
          resolve(results)
        }

        const processTask = async (task: ProbeTask) => {
          const st = states.get(task.root)!
          try {
            if (st.result) return
            if (opts.isCancelled?.()) {
              finish(task.root, 'unknown')
              return
            }
            if (spent >= totalBudget || st.spent >= perDirBudget) {
              finish(task.root, 'unknown')
              return
            }
            spent++
            st.spent++

            let entries: ProbeListEntry[]
            try {
              entries = await opts.list(task.path)
            }
            catch {
              finish(task.root, 'unknown')
              return
            }
            if (st.result) return
            // 输入目录自身（depth 0）列出时顺带记下内置封面：卡片优先用 cover.jpg，
            // 不再联网搜歌手头像 / TMDB 海报。只认目录一级，子目录的图不参与。
            if (task.depth === 0) {
              const cover = pickFolderInsideCover(entries)
              if (cover) {
                st.coverHref = cover.href
                opts.onCover?.(task.root, cover.href)
              }
            }
            const kind = playableKindOf(entries)
            st.hasVideo ||= kind.video
            st.hasAudio ||= kind.audio
            if (kind.video || kind.audio) {
              finish(task.root, 'has')
              return
            }

            const subdirs = entries.filter(entry => entry.isDir)
            if (!subdirs.length) return // 此分支完整枚举，交给 open 计数判定

            const nextDepth = task.depth + 1
            if (nextDepth > maxDepth) {
              // 还有未展开的子目录：不能判 none
              finish(task.root, 'unknown')
              return
            }
            for (const sub of subdirs) {
              st.open++
              queue.push({ root: task.root, path: childPathOf(task.path, sub), depth: nextDepth })
            }
          }
          finally {
            st.open--
            if (st.open === 0 && !st.result) finish(task.root, 'none')
          }
        }

        const pump = () => {
          // 队列按 FIFO 消费：第一轮（每个输入目录各一次）先于第二轮子目录
          while (active < concurrency && queue.length) {
            const task = queue.shift()!
            active++
            void processTask(task).then(() => {
              active--
              pump()
            })
          }
          if (active === 0 && !queue.length) settle()
        }

        for (const dir of dirs) {
          const st = states.get(dir)!
          st.open = 1
          queue.push({ root: dir, path: dir, depth: 0 })
        }
        pump()
      })
    },
  }
}

export function isProbeCacheFresh(entry: DavProbeCacheEntry, now: number = Date.now()): boolean {
  const ttl = entry.has === false ? PROBE_NONE_TTL_MS : PROBE_UNKNOWN_TTL_MS
  return now - entry.at < ttl
}

type ProbeCacheMap = Record<string, Record<string, DavProbeCacheEntry>>

function readAllProbeCache(): ProbeCacheMap {
  try {
    const raw = localStorage.getItem(DAV_PROBE_CACHE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed as ProbeCacheMap : {}
  }
  catch {
    return {}
  }
}

export function readProbeCache(accId: string): Record<string, DavProbeCacheEntry> {
  return readAllProbeCache()[accId] ?? {}
}

export function saveProbeCache(accId: string, entries: Record<string, DavProbeCacheEntry>): void {
  try {
    const all = readAllProbeCache()
    all[accId] = entries

    // 全账号合计超过上限：按 at 最旧淘汰
    const flat: Array<{ accId: string, path: string, at: number }> = []
    for (const [id, map] of Object.entries(all)) {
      for (const [path, entry] of Object.entries(map)) flat.push({ accId: id, path, at: entry.at })
    }
    if (flat.length > MAX_CACHE_ENTRIES) {
      flat.sort((a, b) => a.at - b.at)
      for (const item of flat.slice(0, flat.length - MAX_CACHE_ENTRIES)) {
        const map = all[item.accId]
        if (!map) continue
        delete map[item.path]
        if (!Object.keys(map).length) delete all[item.accId]
      }
    }

    localStorage.setItem(DAV_PROBE_CACHE_KEY, JSON.stringify(all))
  }
  catch {
    // 缓存只是优化，读写失败静默忽略
  }
}