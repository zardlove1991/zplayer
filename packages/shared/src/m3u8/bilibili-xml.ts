import { XMLParser } from 'fast-xml-parser'
import type { DanmakuItem } from '../danmaku/types'

/**
 * 解析 B 站格式弹幕 XML —— 大量国内资源站(包括部分二次元站)用此格式内嵌。
 *
 * XML 结构:
 * ```xml
 * <i>
 *   <d p="time,type,size,color,unixtime,pool,user,id">text</d>
 *   ...
 * </i>
 * ```
 *
 * 字段索引(逗号分隔):
 * - 0: time     出现时间(秒,浮点)
 * - 1: type     类型(1=滚动 4=底部 5=顶部 6=逆向 7=高级 8=代码)
 * - 2: size     字号
 * - 3: color    颜色十进制(需转 0xRRGGBB)
 * - 4: unixtime 发送时间戳
 * - 5: pool     弹幕池(0=普通 1=字幕 2=特殊)
 * - 6: user     发送者 hash
 * - 7: id       弹幕 id
 *
 * 限制:解析后条目上限 MAX_PARSE_ENTRIES,防止超大 XML 拖慢渲染。
 */

const MAX_PARSE_ENTRIES = 5000

/** XMLParser 实例(单例,parser 内部可复用) */
const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  // <d> 内容是文本,需要 textNode
  textNodeName: '#text',
})

/** 解析 B 站 XML 文本 → DanmakuItem 数组 */
export function parseBilibiliDanmakuXml(xmlText: string): DanmakuItem[] {
  if (!xmlText || typeof xmlText !== 'string') return []

  let parsed: unknown
  try {
    parsed = parser.parse(xmlText)
  }
  catch {
    return []
  }

  const root = (parsed as Record<string, unknown>)?.i
  if (!root) return []

  // 兼容 <i><d>...</d><d>...</d></i> 和 <i><d>单元素</d></i>
  const dNodes: unknown[] = Array.isArray(root)
    ? (root as unknown[])
    : [root]

  const items: DanmakuItem[] = []
  for (const node of dNodes) {
    if (items.length >= MAX_PARSE_ENTRIES) break
    const entry = parseDNode(node)
    if (entry) items.push(entry)
  }
  return items
}

function parseDNode(node: unknown): DanmakuItem | null {
  if (!node || typeof node !== 'object') return null
  const n = node as Record<string, unknown>
  if (n['#tagName'] !== 'd' && !('p' in n)) return null

  const p = n.p
  if (typeof p !== 'string') return null

  const parts = p.split(',')
  if (parts.length < 2) return null

  const time = Number(parts[0]) || 0
  const type = Number(parts[1]) || 0
  // color 是十进制(0xRRGGBB 整数),DanmakuItem.color 也按 DPlayer 协议是十进制整数
  const color = Number(parts[3]) || 0xffffff
  const user = parts[7] || ''

  // 文本可能是 "#text" 节点(纯字符串)或对象(textNode)
  const rawText = n['#text']
  const text = typeof rawText === 'string'
    ? rawText
    : (rawText && typeof rawText === 'object' && '#text' in (rawText as Record<string, unknown>)
      ? String((rawText as Record<string, unknown>)['#text'] ?? '')
      : '')

  if (!text) return null

  return { time, type, color, author: user, text }
}