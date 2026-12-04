// WebDAV 媒体墙的文件名解析与 sidecar 选择（纯函数，无 DOM/网络）。
// 解析目标只有一个：把 release 风格的文件名还原成能交给 TMDB 搜索的「片名 + 年份」。
import type { WebDAVDirEntry } from './webdav'

/** <video> 能直接解码、可以抽帧的格式（mkv/avi/ts 会解码失败，不排抽帧）。 */
export const THUMB_VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['.mp4', '.m4v', '.webm', '.mov'])

const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['.jpg', '.jpeg', '.png', '.webp'])

/** 常见 release 噪声：分辨率 / 编码 / 来源 / 音轨 / 语言字幕。 */
const NOISE_RE = /\b(?:2160p|1080p|720p|480p|4k|8k|x264|x265|h264|h265|hevc|av1|web[\s-]?dl|bluray|blu[\s-]?ray|brrip|bdrip|hdtv|dvdrip|remux|hdr|dolby|atmos|aac|ac3|dts|truehd|国语|粤语|英语|中字|简中|繁中|字幕|完整版|未删减|高清|蓝光|抢先版)\b/gi

/** 季集标记：S01E02 / EP03 / 1x02 / 第3集 / 第二季。 */
const SEASON_EPISODE_RE = /\bS\d{1,2}\s*E\d{1,3}\b|\bEP?\d{1,4}\b|\b\d{1,3}x\d{1,3}\b|第\s*\d+\s*[季集]/i

/** 独立 4 位年份（前后不能紧贴字母数字，避免 2014p/aa2014）。 */
const YEAR_RE = /(^|[^a-z0-9])(19\d{2}|20\d{2})(?![a-z0-9])/i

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

/**
 * 文件名 → { title, year? }。
 * 顺序：去扩展名 → 分隔符归一 → 截断季集 → 取第一个年份 → 去噪声 → 清首尾标点。
 * 解析结果过短（< 2 字符）时回退文件名主干，宁可拿原名去搜也不返回空串。
 */
export function parseMediaName(filename: string): { title: string, year?: string } {
  const stem = stemOf(filename).trim()
  let text = stem.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()

  const episodeAt = text.search(SEASON_EPISODE_RE)
  if (episodeAt > 0) text = text.slice(0, episodeAt).trim()

  let year: string | undefined
  // 取最后一个独立年份：片名本身可能含年份（Blade Runner 2049 / 1917 / 2012），
  // 第一个年份往往属于片名，最后一个才是上映年份。
  const yearMatches = [...text.matchAll(new RegExp(YEAR_RE.source, 'gi'))]
  const yearMatch = yearMatches[yearMatches.length - 1]
  if (yearMatch && yearMatch.index !== undefined) {
    year = yearMatch[2]
    // yearMatch.index 指向分隔符（或 0）；片名截到分隔符之前
    text = text.slice(0, yearMatch.index).trim()
  }

  let title = text
    .replace(NOISE_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-([【.]+|[\s\-)\]】.]+$/g, '')
    .trim()

  if (title.length < 2) title = stem
  const parsed: { title: string, year?: string } = { title }
  if (year) parsed.year = year
  return parsed
}

/**
 * 同一目录里为视频找封面图：同名图 → poster.* → folder.* → cover.*。
 * 只认图片扩展名、跳过目录项；返回条目本身（href 可直接拼流代理 URL）。
 */
export function pickSidecarImage(videoName: string, siblings: WebDAVDirEntry[]): WebDAVDirEntry | null {
  const stem = stemOf(videoName).toLowerCase()
  // release 风格文件名（A.2014.1080p.mp4）与简单封面图（A.jpg）按解析出的片名匹配
  const title = parseMediaName(videoName).title.toLowerCase()
  const images = siblings.filter(e => !e.isDir && IMAGE_EXTENSIONS.has(extensionOf(e.name)))
  const byStem = (want: string) => images.find(e => stemOf(e.name).toLowerCase() === want)
  // 图片基名是视频基名的前缀（以 .- _ 空格 等分隔符断开），视为同一片的封面。
  // 取最长前缀：Show.S01E01.jpg 优先于 Show.jpg，Matrix.Reloaded 优先于 Matrix。
  const prefixMatch = images
    .map(e => ({ entry: e, base: stemOf(e.name).toLowerCase() }))
    .filter(({ base }) => base.length > 0 && ['.', ' ', '-', '_'].some(sep => stem.startsWith(`${base}${sep}`)))
    .sort((a, b) => b.base.length - a.base.length)[0]?.entry
  return byStem(stem) ?? prefixMatch ?? byStem(title) ?? byStem('poster') ?? byStem('folder') ?? byStem('cover') ?? null
}