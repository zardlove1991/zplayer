// packages/shared/src/core/datetime.ts
// 日期字符串 → 展示格式（pan / torrent-search 共用）。
// 兼容两种来源：RFC3339（Go time.Time 的 JSON 形态，如 2026-09-01T12:00:00Z）
// 与 RFC822（Torznab RSS pubDate，如 Mon, 01 Sep 2026 12:00:00 +0800）。
// Date.parse 两者都能解（V8/JSC 均支持），解不出原样返回（个别源直接给文本日期）。

/** RFC3339 / RFC822 → "YYYY-MM-DD HH:mm"；空值返回 undefined，解析失败原样返回 */
export function formatDisplayDatetime(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  const ms = Date.parse(raw)
  if (Number.isNaN(ms)) return raw
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Unix 时间戳（秒，torrents-csv created_unix 等）→ "YYYY-MM-DD HH:mm"；非法值返回 undefined */
export function formatUnixDatetime(sec: unknown): string | undefined {
  const n = typeof sec === 'number' ? sec : Number(sec)
  if (!Number.isFinite(n) || n <= 0) return undefined
  const d = new Date(n * 1000)
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
