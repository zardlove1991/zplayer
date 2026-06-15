export function formatDuration(secs: number): string {
  if (!secs) return '--' + ':--'
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

export function formatTime(secs: number): string {
  if (!secs || secs <= 0) return '0:00'
  return formatDuration(secs)
}

/**
 * 将 Unix 时间戳（毫秒）格式化为 M/D HH:mm
 * 用于显示"最近播放"等历史时间
 */
export function formatDateTime(ts: number): string {
  if (!ts || ts <= 0) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
