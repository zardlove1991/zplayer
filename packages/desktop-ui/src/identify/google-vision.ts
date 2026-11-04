/**
 * Google Cloud Vision WEB_DETECTION 提供方（通用影视/任意画面，覆盖非 anime 的「识别更多」）。
 *
 * 契约（Vision v1 REST，稳定形态；**本机无 key 待实测校准**——与 OpenSubtitles/ASSRT
 * 同款「用户自带 key」模式，PlaybackSettings 配置，免费额度 1000 次/月）：
 *   POST https://vision.googleapis.com/v1/images:annotate?key=KEY
 *   { requests: [{ image: { content: <base64 无前缀> }, features: [{ type: 'WEB_DETECTION' }] }] }
 *   → { responses: [{ webDetection: {
 *       bestGuessLabels: [{ label }],
 *       webEntities: [{ description, score }],
 *       pagesWithMatchingImages: [{ url, title }] } }] }
 */
import { bytesToBase64, type FrameIdentifyProvider, type IdentifyResult } from './index'

interface VisionResponse {
  responses?: Array<{
    error?: { message?: string }
    webDetection?: {
      bestGuessLabels?: Array<{ label?: string }>
      webEntities?: Array<{ description?: string, score?: number }>
      pagesWithMatchingImages?: Array<{ url?: string, title?: string }>
    }
  }>
}

export function parseVisionResponse(data: VisionResponse): IdentifyResult[] {
  const det = data.responses?.[0]?.webDetection
  const err = data.responses?.[0]?.error?.message
  if (err) throw new Error(`Vision: ${err}`)
  if (!det) return []
  const out: IdentifyResult[] = []

  // 1) best guess 标签（Google 对画面的最佳猜测，如片名）
  const guess = (det.bestGuessLabels ?? [])
    .map(l => l.label)
    .filter((l): l is string => !!l)
  for (const label of guess.slice(0, 2)) {
    out.push({ provider: 'google-vision', title: label })
  }
  // 2) 高置信度 web 实体（识别出的概念/作品名）
  for (const e of (det.webEntities ?? [])) {
    if (!e.description || (e.score ?? 0) < 0.5) continue
    if (out.some(r => r.title === e.description)) continue
    out.push({
      provider: 'google-vision',
      title: e.description,
      subtitle: `相关度 ${Math.round((e.score ?? 0) * 100)}%`,
      similarity: e.score,
    })
    if (out.length >= 5) break
  }
  // 3) 匹配页面（点开看来源——剧照流通页常直接给出片名）
  for (const p of (det.pagesWithMatchingImages ?? []).slice(0, 3)) {
    if (!p.url) continue
    const title = p.title && p.title.trim() ? p.title : new URL(p.url).hostname
    out.push({
      provider: 'google-vision',
      title,
      subtitle: '匹配页面',
      webUrl: p.url,
    })
  }
  return out.slice(0, 8)
}

export function createGoogleVisionProvider(getKey: () => string, fetchImpl: typeof fetch = window.fetch.bind(window)): FrameIdentifyProvider {
  return {
    id: 'google-vision',
    label: '通用识图（Google Vision）',
    available: () => !!getKey().trim(),
    async identify(bytes: Uint8Array): Promise<IdentifyResult[]> {
      const key = getKey().trim()
      const body = JSON.stringify({
        requests: [{
          image: { content: bytesToBase64(bytes) },
          features: [{ type: 'WEB_DETECTION', maxResults: 10 }],
        }],
      })
      const resp = await fetchImpl(
        `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(key)}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body },
      )
      return parseVisionResponse(await resp.json() as VisionResponse)
    },
  }
}
