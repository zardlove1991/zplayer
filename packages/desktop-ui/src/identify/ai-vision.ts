/**
 * AI 视觉识图提供方（批次 G 扩展）：与 AI 助手**完全同源**——直接用设置页当前配置的
 * baseURL/model/apiKey，无任何识图专用字段。模型需支持图片输入（智谱 glm-4.6v-flash /
 * glm-5.3-flash、通义 qwen-vl-plus 等；纯文本模型上游会报错并透传显示）。
 * 补 trace.moe 不收国产动画/真人剧的盲区。图片经 canvas 降采样（最长边 896 / JPEG q0.85）
 * 控制 token 与体积；createImageBitmap 不可用（异常）时回退原始 PNG。
 */
import { chatCompletion } from '@zplayer/shared/ai'
import { bytesToBase64, type FrameIdentifyProvider, type IdentifyResult } from './index'

export interface AiVisionConfig {
  baseURL: string
  model: string
  apiKey: string
}

const SYSTEM_PROMPT = [
  '你是影视截图识别助手。根据用户提供的动画/影视剧截图判断最可能出自哪部作品。',
  '规则：1) 优先给中文通用名——国产动画/真人剧给中文名，日本动画给常见中文译名；',
  '2) 不确定时按可能性给最多 3 个候选，如实标注置信度；3) 绝不编造不存在的作品名；',
  '4) 只输出 JSON，不输出任何其他文字。',
].join('')

const USER_PROMPT = [
  '识别这张截图出自哪部作品，只输出 JSON：',
  '{"candidates":[{"title":"中文通用名","original":"原文名，没有则空串","episode":集数数字或null,"confidence":"high|medium|low"}]}，',
  '1~3 个候选按可能性排序。',
].join('')

interface AiVisionCandidate {
  title?: unknown
  original?: unknown
  episode?: unknown
  confidence?: unknown
}

function parseEpisode(ep: unknown): number | null {
  if (typeof ep === 'number' && Number.isFinite(ep) && ep > 0) return Math.round(ep)
  if (typeof ep === 'string' && /^\d+$/.test(ep.trim())) return Number(ep.trim())
  return null
}

const CONFIDENCE_LABEL: Record<string, string> = {
  high: '置信度高',
  medium: '置信度中',
  low: '置信度低',
}

/** 解析模型回答：剥代码围栏 → 取首尾大括号 JSON（解析成功即按 JSON 口径返回，含空候选；
 *  兼容 candidates 缺省/裸数组形态）；JSON 破损或无 JSON 时从纯文本捞《片名》/首个短行兜底 */
export function parseAiVisionAnswer(raw: string): IdentifyResult[] {
  const toResult = (c: AiVisionCandidate): IdentifyResult | null => {
    const title = typeof c.title === 'string' ? c.title.trim() : ''
    if (!title) return null
    const original = typeof c.original === 'string' ? c.original.trim() : ''
    const ep = parseEpisode(c.episode)
    const conf = typeof c.confidence === 'string' ? CONFIDENCE_LABEL[c.confidence.trim().toLowerCase()] ?? '' : ''
    const parts = [
      original && original !== title ? original : '',
      ep != null ? `第 ${ep} 集` : '',
      conf,
    ].filter(Boolean)
    return { provider: 'ai-vision', title, subtitle: parts.join(' · ') }
  }

  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const text = (fence ? fence[1] : raw).trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text.slice(start, end + 1))
    }
    catch {
      // JSON 破损（maxTokens 截断等）→ 纯文本兜底
    }
    if (parsed != null) {
      const obj = parsed as { candidates?: unknown } & AiVisionCandidate
      const list: AiVisionCandidate[] = Array.isArray(parsed)
        ? parsed as AiVisionCandidate[]
        : Array.isArray(obj.candidates)
          ? obj.candidates as AiVisionCandidate[]
          : [obj]
      const out: IdentifyResult[] = []
      for (const c of list) {
        const r = toResult(c)
        if (r) out.push(r)
        if (out.length >= 3) break
      }
      return out
    }
  }
  const bracket = raw.match(/《([^《》]{1,60})》/)
  if (bracket) return [{ provider: 'ai-vision', title: bracket[1] }]
  // 短行兜底：剥首尾序号/句末标点后仍无句读才当片名——会话式长句（「抱歉，我无法识别…」）拒绝
  const line = raw.split('\n').map(s => s.trim()).find(Boolean)
  if (line) {
    const cleaned = line.replace(/^[-*•\d.、\s]+/, '').replace(/[。！？.!?"']+/g, '')
    if (cleaned && cleaned.length <= 40 && !/[。！？!?]/.test(cleaned)) {
      return [{ provider: 'ai-vision', title: cleaned }]
    }
  }
  if (!raw.trim()) throw new Error('AI 返回内容为空（回答被思考过程耗尽或模型不支持图片输入）')
  const snippet = raw.trim().replace(/\s+/g, ' ').slice(0, 80)
  throw new Error(`AI 返回格式无法解析：「${snippet}」`)
}

/** 截图降采样为 JPEG data URL（视觉模型按图收 token，1080p PNG 原样发体积浪费） */
async function imageToDataUrl(bytes: Uint8Array, maxDim = 896): Promise<string> {
  try {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height))
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h)
    bitmap.close()
    return canvas.toDataURL('image/jpeg', 0.85)
  }
  catch {
    return `data:image/png;base64,${bytesToBase64(bytes)}`
  }
}

export function createAiVisionProvider(getConfig: () => AiVisionConfig): FrameIdentifyProvider {
  return {
    id: 'ai-vision',
    get label() {
      return `AI 视觉（${getConfig().model.trim()}）`
    },
    available: () => {
      const cfg = getConfig()
      return Boolean(cfg.baseURL.trim() && cfg.model.trim())
    },
    // 始终思考的模型（GLM-5.3 系）时延方差大：简单截图几秒，复杂画面可 30s+，预算放宽到 60s
    timeoutMs: 60000,
    async identify(bytes: Uint8Array): Promise<IdentifyResult[]> {
      const cfg = getConfig()
      const model = cfg.model.trim()
      const dataUrl = await imageToDataUrl(bytes)
      // 思考参数一律不发：GLM 4.6V 系支持 thinking:disabled，但 GLM-5.3 系「始终思考」
      // 不支持关闭，发了直接 1210（2026-10-24 实测）。不发 = 各代模型各自默认行为，
      // 与官方示例一致；maxTokens 给思考留足空间防正文截空（思考 token 计入 max_tokens）。
      const result = await chatCompletion(
        { baseURL: cfg.baseURL, model, apiKey: cfg.apiKey },
        [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: dataUrl } },
              { type: 'text', text: USER_PROMPT },
            ],
          },
        ],
        { temperature: 0.2, maxTokens: 4096, timeout: 55000 },
      )
      return parseAiVisionAnswer(result.content)
    },
  }
}
