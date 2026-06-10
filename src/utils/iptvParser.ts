import type { Channel, ChannelRoute } from '@/types/iptv'

/**
 * 解析国内常见 TXT 直播源格式：
 *
 * 分组行：分组名,#genre#
 * 频道行：频道名,直播地址
 * 频道行带 logo：频道名,直播地址$logo-url
 * 多线路：同名频道出现多次，合并为 routes 数组
 */
export function parseTxtSource(text: string, sourceId: string): Channel[] {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const channelMap = new Map<string, Channel>()
  let currentGroup = '未分组'

  for (const line of lines) {
    // 分组行
    if (line.endsWith(',#genre#')) {
      currentGroup = line.slice(0, -',#genre#'.length).trim()
      continue
    }

    const commaIdx = line.indexOf(',')
    if (commaIdx === -1) continue

    const name = line.slice(0, commaIdx).trim()
    const rest = line.slice(commaIdx + 1).trim()
    if (!name || !rest) continue

    const route = parseRoute(rest)
    if (!route.url) continue

    const key = `${sourceId}::${name}::${currentGroup}`
    const existing = channelMap.get(key)
    if (existing) {
      existing.routes.push(route)
    } else {
      channelMap.set(key, {
        id: generateChannelId(sourceId, name, currentGroup, channelMap.size),
        name,
        group: currentGroup,
        routes: [route],
        iptvSourceId: sourceId,
      })
    }
  }

  return Array.from(channelMap.values())
}

function parseRoute(raw: string): ChannelRoute {
  const parts = raw.split('$')
  const url = parts[0].trim()
  const logo = parts[1]?.trim() || undefined
  return { url, ...(logo ? { logo } : {}) }
}

function generateChannelId(sourceId: string, name: string, group: string, index: number): string {
  return `${sourceId}_${group}_${name}_${index}`
}
