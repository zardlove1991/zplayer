// WebDAV 媒体墙的文件名解析与 sidecar 选择（纯函数，无 DOM/网络）。
// 解析目标：把 release 风格的文件名还原成「片名 + 年份 + 集号」——
// 片名用于 TMDB 搜索与剧集聚合（NAS 上「剑来01~12」必须归成同一部剧）。
import type { WebDAVDirEntry } from './webdav'

/**
 * 尝试抽帧的封装格式。Chromium（Electron 同源）实测能 demux Matroska 里的 H.264，
 * 所以 mkv 也放行；AVI 直接 MEDIA_ERR_SRC_NOT_SUPPORTED。TS 虽然本身能解，但
 * Chromium 只在 URL 以 .ts 结尾时才选 demuxer，而代理 URL 的扩展名在 query 里
 * （/dav?path=/x.ts），必然失败，故排除。
 * 放行只是「可以试」，内部编码解不了时 extractVideoFrame 返回 null，卡片落回图标。
 */
export const THUMB_VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['.mp4', '.m4v', '.webm', '.mov', '.mkv'])

const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['.jpg', '.jpeg', '.png', '.webp'])
const LRC_EXTENSIONS: ReadonlySet<string> = new Set(['.lrc'])

/** 常见 release 噪声：分辨率 / 编码 / 来源 / 音轨（ASCII 部分）。 */
const NOISE_RE = /\b(?:2160p|1080p|720p|480p|4k|8k|x264|x265|h264|h265|hevc|av1|web[\s-]?dl|bluray|blu[\s-]?ray|brrip|bdrip|hdtv|dvdrip|remux|hdr|dolby|atmos|aac|ac3|dts|truehd)\b/gi

/**
 * 中文噪声整簇匹配：JS 的 \b 基于 \w=[A-Za-z0-9_]，汉字不是 \w，
 * 两个汉字之间不存在词边界 → `\b国语\b` 永远匹配不到。
 * 实测「剑来.国语.1080P.mp4」去噪后仍剩「剑来 国语」，TMDB 直接搜废。
 * 末尾的「版」要跟着标签一起吃掉（高清国语版 → 不能只剩一个孤零零的「版」）。
 */
const CJK_NOISE_RE = /(?:中英双语|完整版|未删减|抢先版|蓝光|高清|超清|标清|修复版|重制版|收藏版|原盘|国语|粤语|英语|日语|韩语|中字|简中|繁中|双语|字幕|修复|重制|内嵌|外挂)(?:版)?/g

/** 季集标记：S01E02 / EP03 / 1x02 / 第3集 / 第二季。 */
const SEASON_EPISODE_RE = /\bS\d{1,2}\s*E\d{1,3}\b|\bEP?\d{1,4}\b|\b\d{1,3}x\d{1,3}\b|第\s*\d+\s*[季集]/i

/** 独立 4 位年份（前后不能紧贴字母数字，避免 2014p/aa2014）。 */
const YEAR_RE = /(^|[^a-z0-9])(19\d{2}|20\d{2})(?![a-z0-9])/i

/** 第 N 集 / 第 N 季 */
const CN_EPISODE_RE = /第\s*(\d+)\s*集/
const CN_SEASON_RE = /第\s*(\d+)\s*季/
/** S01E02 */
const SE_RE = /\bS(\d{1,2})\s*E(\d{1,3})\b/i
/** EP03 / E03 */
const EP_RE = /\bEP?(\d{1,4})\b/i
/** 同种分隔符包住的集号：剑来_09_ / Show-05-（前后同一个 - 或 _） */
const DELIMITED_NUM_RE = /([-_])\s*(\d{1,3})\s*\1/
/** 结尾裸数字：剑来01（前面必须不是数字，避免 1917 被当成 917） */
/**
 * 结尾裸数字：剑来01。
 * 前面必须不是数字（1917 不能被当成 917），也不能是拉丁字母（x265 / H265 是编码标签不是集号）。
 */
const TAIL_NUM_RE = /(^|[^A-Za-z0-9])(\d{1,3})$/
/** 前置方括号/圆括号组：[H265] / (高清) / 【国语】 */
const LEADING_BRACKET_RE = /^[[(（【]\s*([^\]）】]*?)\s*[\]）】]\s*/

export interface ParsedMediaName {
  title: string
  year?: string
  season?: number
  episode?: number
}

function extensionOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i).toLowerCase() : ''
}

/** 去掉最后一个扩展名（隐藏文件/无扩展名原样返回）。 */
function stemOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(0, i) : name
}

/** 只放行 <video> 能解码的格式；扩展名大小写不敏感。 */
export function isThumbableVideo(name: string): boolean {
  return THUMB_VIDEO_EXTENSIONS.has(extensionOf(name))
}

/** 是否含中日韩字符（用于区分「编码标签」与「片名片段」）。 */
function hasCjk(text: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/.test(text)
}

/**
 * 前置方括号组：[H265] 剑来 → 剑来（编码标签整体丢掉）；
 * [剑来] 01 → 剑来 01（中文内容是片名，去掉括号保留内容）。
 */
function stripLeadingBracket(text: string): string {
  const m = text.match(LEADING_BRACKET_RE)
  if (!m) return text
  const inner = m[1] || ''
  const rest = text.slice(m[0].length)
  return hasCjk(inner) ? inner + rest : rest
}

/**
 * 集号定位：返回集号在 stem 中的起始下标（用于把片名切干净）与集号本身。
 * 认得四种常见写法：第N集 / SxxExx / EPxx / 同分隔符包住的数字（剑来_09_）。
 */
function findEpisodeMarker(stem: string): { index: number, season?: number, episode?: number } | null {
  const cnEp = stem.match(CN_EPISODE_RE)
  if (cnEp) return { index: cnEp.index!, episode: Number(cnEp[1]) }
  const cnSeason = stem.match(CN_SEASON_RE)
  const se = stem.match(SE_RE)
  if (se) return { index: se.index!, season: Number(se[1]), episode: Number(se[2]) }
  const ep = stem.match(EP_RE)
  if (ep) return { index: ep.index!, episode: Number(ep[1]) }
  const del = stem.match(DELIMITED_NUM_RE)
  if (del) return { index: del.index!, episode: Number(del[2]) }
  if (cnSeason) return { index: cnSeason.index!, season: Number(cnSeason[1]) }
  return null
}

/**
 * 独立解析集号（不切标题用）：给剧集聚合与排序用。
 * 结尾裸数字只在「前面无空格或以中文结尾」时才当集号，避免把 Movie 2 / 1917 误判。
 */
export function extractEpisodeInfo(filename: string): { season?: number, episode?: number } {
  const stem = stripLeadingBracket(stemOf(filename).trim())
  const marker = findEpisodeMarker(stem)
  if (marker) {
    const out: { season?: number, episode?: number } = {}
    if (marker.season !== undefined) out.season = marker.season
    if (marker.episode !== undefined) out.episode = marker.episode
    return out
  }
  const tail = stem.match(TAIL_NUM_RE)
  if (!tail) return {}
  const num = Number(tail[2])
  if (!num) return {}
  const head = stem.slice(0, stem.length - tail[2].length)
  const trimmed = head.trim()
  if (trimmed.length < 2) return {}
  const noSpace = !/\s/.test(head)
  const cjkTail = hasCjk(trimmed.slice(-1))
  if (!noSpace && !cjkTail) return {}
  return { episode: num }
}

/**
 * 文件名 → { title, year?, season?, episode? }。
 * 顺序：去扩展名 → 归一分隔符 → 去前置方括号 → 切季集 → 取年份 → 去噪 → 清首尾标点。
 * 解析结果过短（< 2 字符）时回退文件名主干，宁可拿原名去搜也不返回空串。
 */
export function parseMediaName(filename: string): ParsedMediaName {
  const stem = stemOf(filename).trim()
  const noBracket = stripLeadingBracket(stem)
  let text = noBracket.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()

  let season: number | undefined
  let episode: number | undefined

  // 1) 切季集标记（在归一后的文本上找位置，切完片名干净）
  const marker = findEpisodeMarker(noBracket)
  if (marker) {
    season = marker.season
    episode = marker.episode
    const cut = noBracket.slice(0, marker.index)
    text = cut.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()
  }
  else {
    // 2) 没有显式标记：剥结尾裸数字（剑来01 → 剑来）
    const tail = noBracket.match(TAIL_NUM_RE)
    if (tail) {
      const num = Number(tail[2])
      const head = noBracket.slice(0, noBracket.length - tail[2].length)
      const trimmed = head.trim()
      if (num > 0 && trimmed.length >= 2 && (!/\s/.test(head) || hasCjk(trimmed.slice(-1)))) {
        episode = num
        text = head.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()
      }
    }
  }

  // 3) 年份：取最后一个独立年份（片名本身可能含年份：Blade Runner 2049 / 1917）
  let year: string | undefined
  const yearMatches = [...text.matchAll(new RegExp(YEAR_RE.source, 'gi'))]
  const yearMatch = yearMatches[yearMatches.length - 1]
  if (yearMatch && yearMatch.index !== undefined) {
    year = yearMatch[2]
    text = text.slice(0, yearMatch.index).trim()
  }

  // 4) 去噪：ASCII 标签 + 中文标签（中文词不能靠 \b）
  let title = text.replace(NOISE_RE, ' ').replace(CJK_NOISE_RE, ' ')
  title = title
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-([【.]+|[\s\-)\]】.]+$/g, '')
    .trim()

  if (title.length < 2) title = stem
  const parsed: ParsedMediaName = { title }
  if (year) parsed.year = year
  if (season !== undefined) parsed.season = season
  if (episode !== undefined) parsed.episode = episode
  return parsed
}

/** 刮削器给封面图加的后缀：`Movie - poster.jpg` / `movie-fanart.jpg` / `movie.thumb.jpg`。 */
const SIDECAR_DECOR_RE = /[-_. ](poster|cover|folder|thumb|fanart|backdrop|landscape|banner)$/
/** 同一个主体有多张图时的取舍顺序：竖版海报优先，横版背景图垫底。 */
const SIDECAR_DECOR_ORDER = ['poster', 'cover', 'folder', 'thumb', 'fanart', 'backdrop', 'landscape', 'banner']

/** 去掉刮削器后缀后的图片主体名；没有后缀返回 null（`poster.jpg` 这类通用图不算）。 */
function decoratedBaseOf(name: string): { base: string, decor: string } | null {
  const stem = stemOf(name).toLowerCase()
  const m = stem.match(SIDECAR_DECOR_RE)
  if (!m || !m[1] || m.index === undefined) return null
  // `Movie (2014) - poster` 去掉后缀后还残留 " -", 一并清掉
  return { base: stem.slice(0, m.index).replace(/[-_.\s]+$/, ''), decor: m[1] }
}

/** 目录内置封面的文件名优先级：cover 最高，兼容 Kodi/Emby 的 folder/poster/front。 */
const FOLDER_COVER_STEMS = ['cover', 'folder', 'poster', 'front']
/** 同名的多张图格式优先级（jpeg 与 jpg 等同，按扩展名顺序取第一张）。 */
const FOLDER_COVER_EXTS = ['.jpg', '.jpeg', '.png', '.webp']

/**
 * 目录一级内置的封面图（NAS 刮削器或用户手动放的 cover.jpg）。
 * 这是文件夹卡片的第一优先级：有它就不必联网搜歌手头像 / TMDB 海报。
 * 只认目录直属文件、不递归；没有返回 null。
 */
export function pickFolderInsideCover(entries: WebDAVDirEntry[]): WebDAVDirEntry | null {
  let best: { entry: WebDAVDirEntry, rank: number } | null = null
  for (const entry of entries) {
    if (entry.isDir) continue
    const name = entry.name.toLowerCase()
    const stemRank = FOLDER_COVER_STEMS.indexOf(stemOf(name))
    if (stemRank < 0) continue
    const extRank = FOLDER_COVER_EXTS.indexOf(extensionOf(name))
    if (extRank < 0) continue
    const rank = stemRank * FOLDER_COVER_EXTS.length + extRank
    if (!best || rank < best.rank) best = { entry, rank }
  }
  return best?.entry ?? null
}

/**
 * 同一目录里为视频找封面图：同名图 → 刮削器命名图 → 最长前缀 → 解析片名 → poster/folder/cover。
 * 只认图片扩展名、跳过目录项；返回条目本身（href 可直接拼流代理 URL）。
 */
export function pickSidecarImage(videoName: string, siblings: WebDAVDirEntry[]): WebDAVDirEntry | null {
  const stem = stemOf(videoName).toLowerCase()
  // release 风格文件名（A.2014.1080p.mp4）与简单封面图（A.jpg）按解析出的片名匹配
  const parsed = parseMediaName(videoName)
  const title = parsed.title.toLowerCase()
  const images = siblings.filter(e => !e.isDir && IMAGE_EXTENSIONS.has(extensionOf(e.name)))
  const byStem = (want: string) => images.find(e => stemOf(e.name).toLowerCase() === want)

  // 刮削器给每部片生成的封面：主体名可能是原文件名、也可能被规范成「片名 (年份)」。
  // tinyMediaManager / Kodi 常见 `Interstellar (2014) - poster.jpg`，Emby 常见 `movie-poster.jpg`。
  const keys = new Set<string>([stem, title])
  if (parsed.year) {
    keys.add(`${title} (${parsed.year})`)
    keys.add(`${title}.${parsed.year}`)
    keys.add(`${title} ${parsed.year}`)
  }
  const decorated = images
    .map(e => ({ entry: e, info: decoratedBaseOf(e.name) }))
    .filter((x): x is { entry: WebDAVDirEntry, info: { base: string, decor: string } } =>
      !!x.info && keys.has(x.info.base))
    .sort((a, b) => SIDECAR_DECOR_ORDER.indexOf(a.info.decor) - SIDECAR_DECOR_ORDER.indexOf(b.info.decor))[0]?.entry

  // 图片基名是视频基名的前缀（以 .- _ 空格 等分隔符断开），视为同一片的封面。
  // 取最长前缀：Show.S01E01.jpg 优先于 Show.jpg，Matrix.Reloaded 优先于 Matrix。
  const prefixMatch = images
    .map(e => ({ entry: e, base: stemOf(e.name).toLowerCase() }))
    .filter(({ base }) => base.length > 0 && ['.', ' ', '-', '_'].some(sep => stem.startsWith(`${base}${sep}`)))
    .sort((a, b) => b.base.length - a.base.length)[0]?.entry
  return byStem(stem) ?? decorated ?? prefixMatch ?? byStem(title) ?? byStem('poster') ?? byStem('folder') ?? byStem('cover') ?? null
}

export interface ParsedAudioName {
  title: string
  artist?: string
  /** 音轨号（01. 歌名.flac 这类命名） */
  track?: number
}

/**
 * 音乐文件名 → { title, artist?, track? }。
 * 只认最常见的两种命名：`歌手 - 歌名` 和 `01. 歌名`；其余保留全名当标题，
 * 让调用方用文件夹名兜底歌手，避免把歌名里的连字符误拆成歌手。
 */
export function parseAudioName(filename: string): ParsedAudioName {
  let stem = stemOf(filename).trim()
  if (!stem) stem = filename

  let track: number | undefined
  // 音轨号要在 `.` 归一成空格之前认：01. 歌名 → 歌名
  const trackMatch = stem.match(/^(\d{1,2})\s*[.\-]\s*(.+)$/)
  if (trackMatch) {
    const n = Number(trackMatch[1])
    if (n > 0) {
      track = n
      stem = trackMatch[2].trim()
    }
  }
  stem = stem.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()

  // 只有两侧带空格（或被归一成空格的下划线）的连字符才当歌手/歌名分隔；
  // Rock-Roll 这种歌名里的连字符不能被误拆。
  const sep = stem.match(/^(.+?)\s+[-–—]\s+(.+)$/)
  if (sep && sep[1].trim() && sep[2].trim()) {
    return { title: sep[2].trim(), artist: sep[1].trim(), ...(track !== undefined ? { track } : {}) }
  }
  return { title: stem || filename, ...(track !== undefined ? { track } : {}) }
}

/** 同一目录里与音频同名的 `.lrc`（大小写不敏感）；只认同名，避免把别的歌歌词串过来。 */
export function pickSidecarLrc(audioName: string, siblings: WebDAVDirEntry[]): WebDAVDirEntry | null {
  const stem = stemOf(audioName).toLowerCase()
  return siblings.find(e => !e.isDir && LRC_EXTENSIONS.has(extensionOf(e.name)) && stemOf(e.name).toLowerCase() === stem) ?? null
}
