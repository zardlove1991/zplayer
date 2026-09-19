// packages/shared/src/live/catchup.ts
// catchup（时移回看）模板渲染：把 Channel.playback 里的 "mode-source" 模板
// 渲染成可播放的回放 URL。
//
// 协议边界（AGENTS.md「节目单 tap-jump 跳到过去节目不生效」）：只有源在 m3u 里
// 声明了 catchup / catchup-source（或 URL 含 PLTV/TVOD 自动生成 playseek 模板）
// 才能回看——上游会按模板重新签发 m3u8。没有模板的源一律返回 null，由调用方
// 维持"暂不支持时移"提示；禁止拿旧签名 URL 硬拼 playbackbegin/playbackend
// （旧签名校验新时间窗口必被上游 403）。

/** 支持渲染的 catchup 模式。其余模式（shift / flussonic / TVBox 数字模式等）不支持 */
const SUPPORTED_MODES = ['append', 'default'] as const

/**
 * 解析 "mode-source" 模板的 mode 段。
 * source（URL/查询串）自身可能含 '-'，因此只按第一个 '-' 切分。
 */
export function parseCatchupMode(playback: string): string {
  const idx = playback.indexOf('-')
  return idx > 0 ? playback.slice(0, idx) : playback
}

/** 频道是否具备可渲染的回看模板（UI 用它决定过去节目可不可点） */
export function isCatchupSupported(playback?: string): boolean {
  return !!playback && (SUPPORTED_MODES as readonly string[]).includes(parseCatchupMode(playback))
}

/**
 * 按 catchup 模板的日期格式串渲染时间戳。
 * 支持 y/M/d/H/m/s 重复字符（长度即补零位数，如 yyyyMMddHHmmss）与 unix/epoch（秒）。
 * 无法识别的格式返回 null（调用方整体放弃渲染，不产出半成品 URL）。
 *
 * 渲染时钟固定 +08:00（与 parseXmltvTime 的缺省时区一致，国内 IPTV 主流）：
 * EPG 起止是 UTC instant，若按设备本地时区渲染，跨时区设备会拼出漂移的时间窗口。
 */
const RENDER_TZ_OFFSET_MS = 8 * 60 * 60 * 1000

function formatCatchupTime(ts: number, fmt: string): string | null {
  if (/^(unix|epoch)$/i.test(fmt)) return String(Math.floor(ts / 1000))
  if (!/[yMdHms]/.test(fmt)) return null
  const d = new Date(ts + RENDER_TZ_OFFSET_MS)
  const values: Record<string, number> = {
    y: d.getUTCFullYear(),
    M: d.getUTCMonth() + 1,
    d: d.getUTCDate(),
    H: d.getUTCHours(),
    m: d.getUTCMinutes(),
    s: d.getUTCSeconds(),
  }
  let out = ''
  let i = 0
  while (i < fmt.length) {
    const ch = fmt[i]
    if (ch in values) {
      let run = 0
      while (i < fmt.length && fmt[i] === ch) {
        run++
        i++
      }
      out += String(values[ch]).padStart(run, '0')
    }
    else {
      out += ch
      i++
    }
  }
  return out
}

/** ${(b)fmt} = 节目开始时间，${(e)fmt} = 节目结束时间 */
const PLACEHOLDER_RE = /\$\{\((b|e)\)([^}]+)\}/g

/** append 模式：把模板片段（通常是 ?xxx=... 查询串）拼到当前线路 URL 后 */
function appendToUrl(baseUrl: string, fragment: string): string {
  if (fragment.startsWith('?')) {
    return baseUrl.includes('?') ? `${baseUrl}&${fragment.slice(1)}` : baseUrl + fragment
  }
  if (fragment.startsWith('&')) {
    return baseUrl.includes('?') ? baseUrl + fragment : `${baseUrl}?${fragment.slice(1)}`
  }
  return baseUrl.includes('?') ? `${baseUrl}&${fragment}` : `${baseUrl}?${fragment}`
}

/**
 * 把回看模板渲染为最终回放 URL。
 *
 * @param playback   Channel.playback，"mode-source" 格式
 * @param start      节目开始时间（unix ms）
 * @param end        节目结束时间（unix ms）
 * @param channelUrl 当前线路的直播 URL（append 模式拼在其后）
 * @returns 渲染后的 URL；模板缺失 / 模式不支持 / 占位符无法识别时返回 null
 *
 * @example
 * renderCatchupUrl(
 *   'append-?playbackbegin=${(b)yyyyMMddHHmmss}&playbackend=${(e)yyyyMMddHHmmss}',
 *   start, end, 'http://x/live.m3u8',
 * ) // 'http://x/live.m3u8?playbackbegin=20260919120000&playbackend=20260919130000'
 */
export function renderCatchupUrl(
  playback: string,
  start: number,
  end: number,
  channelUrl: string,
): string | null {
  const idx = playback.indexOf('-')
  if (idx <= 0) return null
  const mode = playback.slice(0, idx)
  const source = playback.slice(idx + 1)

  let rendered = ''
  let cursor = 0
  for (const m of source.matchAll(PLACEHOLDER_RE)) {
    const piece = formatCatchupTime(m[1] === 'b' ? start : end, m[2])
    if (piece === null) return null
    rendered += source.slice(cursor, m.index) + piece
    cursor = m.index + m[0].length
  }
  rendered += source.slice(cursor)

  if (mode === 'append') {
    const url = appendToUrl(channelUrl, rendered)
    return /^https?:\/\//.test(url) ? url : null
  }
  if (mode === 'default') {
    // default 模式：模板本身就是完整回放 URL
    return /^https?:\/\//.test(rendered) ? rendered : null
  }
  return null
}
