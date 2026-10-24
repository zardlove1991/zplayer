/**
 * 截图识片（批次 G）——多提供方可扩展注册表。
 *
 * 调研结论（2026-10-15，docs/KAZUMI-DEV-PLAN-2026-10.md 可选批次 G）：
 * - anime：trace.moe 是唯一免费公开 API（实测契约见 trace-moe.ts）；
 * - 影视/剧集：无主流免费 API（VidScio/WMIT/traceclips 均为消费级 App 无公开 API）；
 *   程序化通用方案 = Google Cloud Vision WEB_DETECTION（用户自带 key，与
 *   OpenSubtitles/ASSRT key 同模式；免费额度 1000 次/月——**待用户带 key 实测校准**）；
 * - 扩展：新增提供方 = 实现 FrameIdentifyProvider + registry 加一行（SerpApi Google
 *   Lens、SauceNAO 等将来可按此接入）。
 */

export interface IdentifyResult {
  /** 提供方 id（'trace-moe' / 'google-vision' / …） */
  provider: string
  /** 最佳显示名（trace.moe=文件名清洗；vision=bestGuess/webEntities） */
  title: string
  /** 第二行：集数/时间戳/相似度 或 匹配页面标题 */
  subtitle?: string
  /** 0~1；vision 无相似度概念则缺省 */
  similarity?: number
  /** 可打开的网页（vision 匹配页 / trace.moe 预览） */
  webUrl?: string
  /** 预览图（trace.moe 命中帧） */
  imageUrl?: string
}

export interface FrameIdentifyProvider {
  id: string
  label: string
  /** false = 未配置不可用（如缺 key），UI 不显示该组 */
  available(): boolean
  identify(bytes: Uint8Array): Promise<IdentifyResult[]>
  /** 单方识别预算（毫秒），缺省 IDENTIFY_TIMEOUT_MS；慢方（视觉大模型思考时长方差大）可放宽 */
  timeoutMs?: number
}

export const IDENTIFY_TIMEOUT_MS = 30000

/** 单方识别的收尾结果（成功带 results，失败带 error） */
export interface IdentifyGroupResult {
  provider: string
  label: string
  error?: string
  results: IdentifyResult[]
}

/** bytes → 无前缀 base64（Vision API 要 content 字段） */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}

/** 并行跑全部可用提供方；单方失败不拖垮整体（以 error 结果回报）。
 *  onSettled 渐进回调：每方 settle 立即上报（快方先上屏，不等慢方——trace.moe 秒回、AI 视觉慢几十秒）。 */
export async function runFrameIdentify(
  providers: FrameIdentifyProvider[],
  bytes: Uint8Array,
  onSettled?: (group: IdentifyGroupResult) => void,
): Promise<IdentifyGroupResult[]> {
  const usable = providers.filter(p => p.available())
  return Promise.all(usable.map(async (p) => {
    let group: IdentifyGroupResult
    try {
      const results = await Promise.race([
        p.identify(bytes),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), p.timeoutMs ?? IDENTIFY_TIMEOUT_MS)),
      ])
      group = { provider: p.id, label: p.label, results }
    }
    catch (e) {
      group = { provider: p.id, label: p.label, error: (e as Error)?.message || String(e), results: [] }
    }
    onSettled?.(group)
    return group
  }))
}
