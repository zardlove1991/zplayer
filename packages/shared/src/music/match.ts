import type { MusicSong } from './adapters/types'

/**
 * 标题归一化：转小写并去掉括号备注（Live / Remix / 伴奏 等）以便跨源匹配。
 */
export function normalizeTitle(s: string): string {
  return (s || '').trim().toLowerCase().replace(/\s*[(（].*$/, '').trim()
}

/** 取主歌手（第一个，按分隔符切分），用于跨源搜索关键词 / 匹配。 */
export function primaryArtistOf(song: MusicSong): string {
  return (song.artist || '').split(/[,/，、&]/)[0].trim()
}

/** 构造跨源搜索关键词：标题 + 主歌手（无歌手时仅标题）。 */
export function buildSearchKeyword(song: MusicSong): string {
  if (!song.title) return ''
  const artist = primaryArtistOf(song)
  return artist ? `${song.title} ${artist}` : song.title
}

/**
 * 跨源同名歌匹配。
 * - strict=true（默认，用于酷我/酷狗等传统源）：标题精确 + 主歌手吻合 + 时长接近三者齐过，
 *   避免换到同名异曲或翻唱。
 * - strict=false（B 站兜底）：仅标题精确即可，接受 UP 主自制/翻唱——B 站以 UGC 为主，
 *   按原唱歌手过滤会全军覆没。
 */
export function matchSong(candidates: MusicSong[], original: MusicSong, strict = true): MusicSong | undefined {
  const ot = normalizeTitle(original.title)
  if (!ot) return undefined
  const primaryArtist = primaryArtistOf(original).toLowerCase()

  if (!strict) {
    // B 站宽松：视频标题常带《》、UP 主描述、音质标注等，用「标题包含歌名」匹配；
    // 优先标题或歌手也带原唱的，找不到再退到第一个含歌名的
    const containsTitle = candidates.filter(c => normalizeTitle(c.title).includes(ot))
    if (!containsTitle.length) return undefined
    if (!primaryArtist) return containsTitle[0]
    return containsTitle.find(c =>
      normalizeTitle(c.title).includes(primaryArtist)
      || (c.artist || '').toLowerCase().includes(primaryArtist),
    ) || containsTitle[0]
  }

  // 严格：标题精确 + 主歌手 + 时长接近（任一方 duration 为 0 跳过时长校验）
  const titleExact = candidates.filter(c => normalizeTitle(c.title) === ot)
  if (!titleExact.length) return undefined
  return titleExact.find((c) => {
    if (primaryArtist && !(c.artist || '').toLowerCase().includes(primaryArtist)) return false
    if (original.duration > 0 && c.duration > 0 && Math.abs(c.duration - original.duration) > 15)
      return false
    return true
  })
}

/**
 * 歌曲身份键：id + source 双字段相等。队列定位 / 当前曲高亮 / 去重的唯一比较
 * 口径——收编（2026-10 C9）前全仓 11+ 处裸比较，新代码不要再写内联比较。
 * 注意：持久化键（下载记录 `${source}:${id}` 等）是存储格式，不在此收编范围。
 */
export function isSameSong(a: Pick<MusicSong, 'id' | 'source'>, b: Pick<MusicSong, 'id' | 'source'>): boolean {
  return a.id === b.id && a.source === b.source
}

export interface ParsedPlaylistLink {
  source: string
  id: string
}

/**
 * 歌单分享链接解析：从文本里识别音乐源与歌单 id。
 * 支持：
 * - 网易云 music.163.com/#/playlist?id=xxx（纯数字默认按网易云）
 * - QQ 音乐 y.qq.com/n/ryqq/playlist/xxx、portal/playlist.html?id=xxx（id 为数字 dissid）
 * - 酷我 kuwo.cn/playlist_detail/xxx、?pid=xxx
 * 供桌面端 MusicMine 与 mobile 端 music-mine 的「从链接导入歌单」共用。
 */
export function parsePlaylistLink(input: string): ParsedPlaylistLink | null {
  const raw = input.trim()
  if (!raw) return null
  if (/^\d+$/.test(raw)) return { source: 'netease', id: raw }
  if (/163\.com/i.test(raw)) {
    const m = raw.match(/playlist\?id=(\d+)/i) || raw.match(/playlist\/(\d+)/i)
    if (m) return { source: 'netease', id: m[1] }
  }
  if (/qq\.com/i.test(raw)) {
    const m = raw.match(/playlist\/(\d+)/i) || raw.match(/[?&]id=(\d+)/i)
    if (m) return { source: 'qq', id: m[1] }
  }
  if (/kuwo\.cn/i.test(raw)) {
    const m = raw.match(/playlist_detail\/(\d+)/i) || raw.match(/[?&]pid=(\d+)/i)
    if (m) return { source: 'kuwo', id: m[1] }
  }
  return null
}
