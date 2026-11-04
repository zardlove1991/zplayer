/**
 * trace.moe 提供方（anime 截图识别，免费公开 API）。
 * 契约 2026-10-15 curl 实测（AGENTS 规矩：外部契约以实测为准）：
 *   POST https://api.trace.moe/search?cutBorders  (multipart: image=<file>)
 *   → { quota, quotaUsed, frameCount, error, result: [{
 *       anilist, filename, episode, episode_start, episode_end,
 *       from, at, to, duration, similarity, video, image }] }
 * 响应可能带 error 字段（空串=正常）；低质量图返回 "Failed to process image"（HTTP 200）。
 */
import { bytesToBase64, type FrameIdentifyProvider, type IdentifyResult } from './index'

interface TraceMoeItem {
  filename?: string
  episode?: number | number[]
  from?: number
  to?: number
  similarity?: number
  video?: string
  image?: string
}

interface TraceMoeResponse {
  error?: string
  result?: TraceMoeItem[]
}

/** 文件名清洗：`[组] 标题 - 03v2 (720p) [hash].mkv` → `标题`；失败回退去扩展名 */
export function cleanTraceMoeTitle(filename: string): string {
  const noExt = filename.replace(/\.[a-z0-9]{2,4}$/i, '')
  // 去 [组名] / （分辨率）/ [hash] 块
  let s = noExt.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()
  // 去尾部「 - 03」「 - 03v2」集数尾巴（裸数字尾巴不剥——「Ocean's 12」是片名）
  s = s.replace(/\s+-\s+\d+(?:v\d+)?\s*$/i, '').trim()
  if (s) return s
  // 全括号形态（日式命名 [DmzJ][Kuragehime][02][x264_AAC]）：标题本身就在括号里——
  // 取「最长内容段」当标题（冒烟实测形态；hash 样纯 hex 段天然短不会赢）
  const segs = [...noExt.matchAll(/\[([^\]]+)\]|\(([^)]+)\)/g)]
    .map(m => m[1] || m[2] || '')
    .filter(t => t && !/^[0-9a-f]{8,}$/i.test(t) && !/^\d[\d_|-]*$/.test(t))
  if (segs.length) {
    return segs.reduce((a, b) => (b.length > a.length ? b : a))
  }
  return noExt
}

/** 秒 → m:ss 展示 */
export function fmtTimestamp(sec?: number): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return ''
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

export function parseTraceMoeResponse(data: TraceMoeResponse): IdentifyResult[] {
  if (data.error) throw new Error(`trace.moe: ${data.error}`)
  const items = data.result ?? []
  return items
    .filter(it => (it.similarity ?? 0) >= 0.6)
    .slice(0, 5)
    .map((it) => {
      const ep = Array.isArray(it.episode) ? it.episode[0] : it.episode
      // <90% 标低置信：库里没有的画面（如国产动画）也会聚到 ~0.89 的最近邻噪声带，
      // 不标会把误报衬得像真命中（2026-10-24 国产 3D 动画实测 5 条全 89% 全错）
      const lowConfidence = (it.similarity ?? 0) < 0.9 ? '（低置信）' : ''
      const parts = [
        ep != null ? `第 ${ep} 集` : '',
        fmtTimestamp(it.from),
        it.similarity != null ? `${Math.round(it.similarity * 100)}%${lowConfidence}` : '',
      ].filter(Boolean)
      return {
        provider: 'trace-moe',
        title: cleanTraceMoeTitle(it.filename || '未知名'),
        subtitle: parts.join(' · '),
        similarity: it.similarity,
        webUrl: it.video,
        imageUrl: it.image,
      }
    })
}

export function createTraceMoeProvider(fetchImpl: typeof fetch = window.fetch.bind(window)): FrameIdentifyProvider {
  return {
    id: 'trace-moe',
    label: '动画场景（trace.moe，仅日本动画）',
    available: () => true,
    async identify(bytes: Uint8Array): Promise<IdentifyResult[]> {
      void bytesToBase64 // 保持与 index 的依赖关系可见（实际编码在 Vision 侧用）
      const form = new FormData()
      form.append('image', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'frame.png')
      const resp = await fetchImpl('https://api.trace.moe/search?cutBorders&size=small', {
        method: 'POST',
        body: form,
      })
      const data = await resp.json() as TraceMoeResponse
      return parseTraceMoeResponse(data)
    },
  }
}
