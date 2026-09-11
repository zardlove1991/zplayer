// apps/desktop/src/subtitle/providers/zip.ts
// 下载字节 → 字幕文件列表：zip 嗅探（PK 头）+ 解包 + 条目名消毒，裸 srt/vtt 单文件直返。

import { unzipSync } from 'fflate'
import type { SubtitleFile, SubtitleFormat } from './types'

/** zip 本地文件头签名 */
const ZIP_MAGIC = [0x50, 0x4b]

export function formatFromName(name: string): SubtitleFormat | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.srt')) return 'srt'
  if (lower.endsWith('.vtt')) return 'vtt'
  if (lower.endsWith('.rt')) return 'rt'
  if (lower.endsWith('.ass') || lower.endsWith('.ssa')) return 'ass'
  return null
}

/** 条目名消毒：先拒路径穿越（原始名含 .. 即拒），再取 basename */
function sanitizeEntryName(name: string): string {
  if (name.includes('..')) return ''
  return name.split(/[\\/]/).pop() ?? ''
}

/** 旧打包器（Windows）用 GBK 编码条目名，fflate 按 latin1 解出高位字符——gb18030 还原成可读中文 */
export function readableEntryName(name: string): string {
  if (/^[\x20-\x7e]*$/.test(name)) return name // 纯可打印 ASCII
  try {
    const raw = Uint8Array.from(name, c => c.charCodeAt(0) & 0xff)
    const decoded = new TextDecoder('gb18030').decode(raw)
    return decoded.includes('\uFFFD') ? name : decoded
  } catch {
    return name
  }
}

/**
 * 字节 → 字幕文件列表。
 * - zip：解包取字幕格式条目（多条目全返回）；包内没有字幕文件时 throw 并列出实际内容
 * - 非 zip：按单字幕文件处理（格式从名字嗅探，嗅探不出默认 srt）
 */
export function bytesToFiles(baseName: string, bytes: Uint8Array): SubtitleFile[] {
  if (bytes[0] === ZIP_MAGIC[0] && bytes[1] === ZIP_MAGIC[1]) {
    const files: SubtitleFile[] = []
    const allNames: string[] = []
    const entries = unzipSync(bytes)
    for (const [entryName, content] of Object.entries(entries)) {
      const safe = sanitizeEntryName(entryName)
      allNames.push(readableEntryName(safe || entryName))
      const format = safe ? formatFromName(safe) : null
      if (!format || content.length === 0) continue
      files.push({ name: readableEntryName(safe), format, bytes: content })
    }
    if (files.length === 0) {
      throw new Error(`压缩包内没有字幕文件（内含：${allNames.join('、') || '空'}）`)
    }
    return files
  }
  const format = formatFromName(baseName) ?? 'srt'
  return [{ name: baseName.endsWith('.srt') || baseName.endsWith('.vtt') || baseName.endsWith('.rt') ? baseName : `${baseName}.srt`, format, bytes }]
}
