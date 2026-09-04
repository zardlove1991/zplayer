/**
 * m3u8 playlist 解析 —— 从 playlist 文本中提取弹幕轨道 URL
 *
 * 国内二次元资源站(feifei/ffzy/动漫等)普遍在 m3u8 playlist 中以自定义 tag
 * 携带弹幕 URL,弹幕 XML 用 B 站 `<d p="time,type,size,color,...">text</d>` 格式。
 *
 * 支持扫描:
 * 1. `#EXT-X-DANMAKU:URI` 自定义标准(部分站)
 * 2. `#EXT-X-MEDIA TYPE=SUBTITLES GROUP-ID="dm"...`  bilibili 系
 * 3. `#EXT-X-MEDIA TYPE=DANMAKU ...`                  自部署站
 * 4. 启发式:URL 行以 `.xml` / `.json` 结尾 + 前一行 `#EXTINF` 时长为 0
 *
 * URL 相对路径按 baseUrl 解析为绝对。
 */

/**
 * 从 m3u8 文本提取 variant playlist URL(master playlist 的子 playlist)
 *
 * master playlist 结构:
 * ```
 * #EXTM3U
 * #EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1350x1080
 * 2000k/hls/mixed.m3u8       ← variant URL(相对/绝对)
 * ```
 *
 * 返回空数组 = 不是 master playlist(是 variant/media playlist 本身)
 */
export function extractVariantUrls(playlistText: string, baseUrl: string): string[] {
  const lines = playlistText.split(/\r?\n/)
  const seen = new Set<string>()
  const result: string[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim()
    // #EXT-X-STREAM-INF 后紧跟的 URL 行就是 variant
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const next = lines[i + 1]?.trim() ?? ''
      if (next && !next.startsWith('#')) {
        const url = resolveUrl(next, baseUrl)
        if (url && !seen.has(url)) {
          seen.add(url)
          result.push(url)
        }
      }
    }
  }

  return result
}

/** 解析 m3u8 文本,返回弹幕轨道完整 URL 列表(去重保序) */
export function extractDanmakuTracks(playlistText: string, baseUrl: string): string[] {
  const lines = playlistText.split(/\r?\n/)
  const seen = new Set<string>()
  const result: string[] = []

  function pushUrl(raw: string) {
    const url = resolveUrl(raw.trim(), baseUrl)
    if (!url || seen.has(url)) return
    seen.add(url)
    result.push(url)
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]!.trim()
    if (!line) {
      i++
      continue
    }

    // 1) #EXT-X-DANMAKU:URI (单行 tag)
    if (line.startsWith('#EXT-X-DANMAKU:')) {
      const uri = line.slice('#EXT-X-DANMAKU:'.length).trim()
      if (uri) pushUrl(uri)
      i++
      continue
    }

    // 2) #EXT-X-MEDIA TYPE=SUBTITLES GROUP-ID="dm" ... (bilibili 系)
    // 3) #EXT-X-MEDIA TYPE=DANMAKU ...  (自部署,任何 GROUP-ID 都行)
    if (line.startsWith('#EXT-X-MEDIA:')) {
      let danmakuUrl: string | null = null
      if (line.includes('TYPE=DANMAKU')) {
        // TYPE=DANMAKU 已明确,直接识别
        const m = line.match(/URI="([^"]*)"/)
        if (m?.[1]) danmakuUrl = m[1]
      }
      else if (line.includes('TYPE=SUBTITLES')) {
        // TYPE=SUBTITLES 需 GROUP-ID 含 dm/danmaku 标识(避免误判中文字幕轨)
        const groupMatch = line.match(/GROUP-ID="([^"]*)"/)
        const groupId = groupMatch?.[1] ?? ''
        if (/dm|danmaku|barrage|弹/i.test(groupId)) {
          const m = line.match(/URI="([^"]*)"/)
          if (m?.[1]) danmakuUrl = m[1]
        }
      }
      if (danmakuUrl) pushUrl(danmakuUrl)
      i++
      continue
    }

    // 4) 启发式:URL 行以 .xml / .json 结尾 + 前一行 #EXTINF 时长=0
    if (!line.startsWith('#') && (line.endsWith('.xml') || line.endsWith('.json'))) {
      const prevLine = i > 0 ? lines[i - 1]!.trim() : ''
      const extinfMatch = prevLine.match(/^#EXTINF:([\d.]+)/)
      const duration = extinfMatch ? Number(extinfMatch[1]) : Infinity
      if (duration === 0) {
        pushUrl(line)
      }
      i++
      continue
    }

    i++
  }

  return result
}

/** 解析相对 URL 为绝对 URL(baseUrl 是 playlist 自身的 URL) */
function resolveUrl(raw: string, baseUrl: string): string {
  if (!raw) return ''
  // 已是绝对 URL(http/https/protocol-relative)
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || raw.startsWith('//')) {
    return raw
  }
  // 协议相对:继承 baseUrl 的协议
  if (raw.startsWith('//') && baseUrl.startsWith('//')) {
    return baseUrl.slice(0, baseUrl.indexOf('/', 2)) + raw
  }
  // 相对路径:按 baseUrl 解析
  try {
    return new URL(raw, baseUrl).toString()
  }
  catch {
    return ''
  }
}