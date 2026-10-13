// 集数复合串与直链判定（插件侧实现）。
// 「第N集$url」复合串格式是 CMS 生态硬约定——下游取 URL 必须先拆（AGENTS.md / memory
// cms-episode-name-url-format）；desktop 侧同款在 apps/desktop/src/composables/usePlaybackSource.ts::parseEpisodeUrl，
// 本文件是插件侧孪生——**改语义必须两端同步**（口径：按 $ 分割，首个 $ 前为集名，其后为 URL；
// 无 $ 时整串当 URL、集名回退「第N集」）。

/** 直链媒体判定。与 usePlaybackSource::DIRECT_MEDIA_URL 同步（改一处必改另一处）。 */
export const DIRECT_MEDIA_URL = /\.(?:m3u8|mpd|mp4|flv|mkv|webm)(?:[?#]|$)/i

export interface ParsedEpisode {
  name: string
  url: string
}

export function parseEpisodeCompound(raw: string, index = 0): ParsedEpisode {
  const idx = raw.indexOf('$')
  if (idx === -1) {
    return { name: `第${index + 1}集`, url: raw }
  }
  const name = raw.slice(0, idx).trim()
  const url = raw.slice(idx + 1).trim()
  // name 含多个 $（集名里带 $ 罕见）时，首个 $ 前是集名、其余全是 URL 一部分——slice 已保证
  return { name: name || `第${index + 1}集`, url }
}

/**
 * 集号提取：集名里的「第12集」「第12话」「第12期」「12」形态，阿拉伯数字。
 * 用于把识别出的 episode 对齐到集列表下标；对不上回 null（调用方回退第 1 集 / 0 下标）。
 */
export function episodeNumberFromName(name: string): number | null {
  const m = name.match(/第?\s*(\d{1,4})\s*[集期话回]?/)
  if (!m) return null
  const n = Number(m[1])
  return Number.isInteger(n) && n > 0 ? n : null
}
