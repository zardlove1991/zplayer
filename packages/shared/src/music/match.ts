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
