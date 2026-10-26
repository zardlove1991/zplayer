// 线路智能默认（批次 A2，对标 LibreTV src/lib/cms-parser.ts:54-70）。
//
// 量子/非凡等采集源的第一条线路常是 `share/<hex>` 网页中转页——zplayer 不是播不了
// （shared 的 resolveMediaFromPlayPage 会从播放页 HTML 解析真实流地址），但多一跳解析
// 就多一类失败面（解析链超时 / 站点改版）。优先选**包含 .m3u8 直链的线路**，
// 均无则回退第一条（保持旧行为）。
//
// 判定对象必须是「上游原始 playUrls」：代理包装后的 URL 可能被 sign 参数毁掉尾字符
// （AGENTS「判定面留在上游原始 URL」惯例）。同理只看扩展名/query 边界，不看 content-type。

/** `.m3u8` 直链（大小写不敏感；允许 query/hash 尾随，但要防止 `.m3u8x` 之类误命中） */
const DIRECT_M3U8 = /\.m3u8(?:[?#]|$)/i

/** 集条目形如「第01集$https://host/index.m3u8」；无 `$` 时整串即 URL。 */
export function episodeUrlOf(raw: string): string {
  const idx = raw.indexOf('$')
  return idx === -1 ? raw : raw.slice(idx + 1)
}

/**
 * 集条目「名称$URL」解析（useSourceSwitch 的测速 playUrl 与 loadSwitchTarget 集对齐
 * 共用，防多副本漂移）。无 `$` 时 name 用 fallback、整串即 URL；URL 含字面 `$`
 * （sign 参数等）完整保留——indexOf 口径，split('$')[1] 会把 sign 后段截掉。
 */
export function parseEpisodeEntry(raw: string, fallbackName: string): { name: string, url: string } {
  const idx = raw.indexOf('$')
  if (idx === -1)
    return { name: fallbackName, url: raw }
  return { name: raw.slice(0, idx), url: raw.slice(idx + 1) }
}

function lineHasDirectM3u8(episodes: unknown): boolean {
  // Array.isArray 挡畸形条目（如整行是 string：'第01集$https://…' 有 .length，会绕过
  // 空值守卫直接 .some throw）——docstring 承诺「非法入参 → 0」，不能靠调用方类型自觉
  if (!Array.isArray(episodes) || episodes.length === 0)
    return false
  return episodes.some(raw => DIRECT_M3U8.test(episodeUrlOf(String(raw ?? ''))))
}

/**
 * 返回应默认选中的线路下标：
 * - 存在包含 .m3u8 直链的线路 → 序号最小的那条；
 * - 全部是中转页 / 空列表 / 非法入参 → 0（回退第一条，与旧行为一致）。
 */
export function pickPreferredFlagIndex(playUrls: string[][] | undefined | null): number {
  if (!Array.isArray(playUrls))
    return 0
  for (let i = 0; i < playUrls.length; i++) {
    if (lineHasDirectM3u8(playUrls[i]))
      return i
  }
  return 0
}
