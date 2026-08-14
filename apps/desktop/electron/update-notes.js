// 更新日志 HTML → 纯文本（electron-updater GitHub 源返回 HTML releaseNotes）。
export function releaseNotesText(notes) {
  if (Array.isArray(notes)) {
    return notes
      .map((n) => (n && typeof n.note === 'string' ? n.note : ''))
      .filter(Boolean)
      .join('\n\n')
  }
  if (typeof notes !== 'string' || !notes.trim()) return ''
  return notes
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<h[1-6][^>]*>/gi, '\n')
    .replace(/<p[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
