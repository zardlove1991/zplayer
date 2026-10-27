// apps/cli/src/probe/episode.ts
// 「第N集$url」复合串拆分（CMS 生态硬约定——下游取 URL 必须先拆）。
// 孪生实现（改语义必须同步）：
//   apps/desktop/src/composables/usePlaybackSource.ts::parseEpisodeUrl
//   apps/extension/src/shared/episodes.ts::parseEpisodeCompound
// 口径：按 $ 分割，首个 $ 前为集名，其后为 URL；无 $ 时整串当 URL、集名回退「第N集」。
export interface ParsedEpisode {
  name: string
  url: string
}

export function parseEpisodeCompound(raw: string, index = 0): ParsedEpisode {
  const idx = raw.indexOf('$')
  const fallbackName = `第${index + 1}集`
  if (idx < 0) return { name: fallbackName, url: raw }
  return { name: raw.slice(0, idx) || fallbackName, url: raw.slice(idx + 1) }
}
