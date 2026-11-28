// 字节数格式化（对齐 TorrentFileSelectModal 既有内联形态：0 B / KB 取整 / MB、GB 一位小数，1024 进制）
export function formatBytes(n: number): string {
  if (!n) return '0 B'
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024).toFixed(0)} KB`
}