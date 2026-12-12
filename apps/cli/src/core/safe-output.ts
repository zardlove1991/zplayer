// apps/cli/src/core/safe-output.ts
// MCP 出参安全化的唯一出口：深度脱敏 + 去 URL 查询串 + 限长。工具返回的每个字节都会进模型
// 上下文——原始观测里的 checks.*.reason / channels[].error 带完整 URL（含 token / sign 等凭据），
// 不得直接返回。CLI 不走这里（保持渲染层脱敏，见 report/schema.ts）。
import { redactText } from '../redact'

/** 键名命中即整值打码（不依赖字符串里是否出现 URL）。键名先归一（去 -/_、转小写）再整词匹配：
 *  token / api_key / drpy_token / accessToken / Set-Cookie 命中，tokenCount / keyword 不误伤。 */
const SENSITIVE_KEY_RE = /^(?:set)?cookie$|^authorization$|password$|^passwd$|secret$|token$|^auth$|credential$|privatekey$|^apikey$|^username$/i
/** URL 的查询串整体丢弃：凭据参数名枚举不完（签名、分享码、各家自定义名），MCP 出参不需要查询串。
 *  终止符含 CJK / 全角标点——错误文案常是「（https://…?…）」形态，不带会连同右括号一起吞掉。 */
const URL_QUERY_RE = /(https?:\/\/[^\s?#"')\]\u3000-\u303F\uFF00-\uFFEF]+)[?#][^\s<>"')\]\u3000-\u303F\uFF00-\uFFEF]*/g
/** 控制字符与双向覆盖符：上游标题 / 频道名里夹带的换行、零宽字符会被原样带进模型上下文。 */
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069\uFEFF]/g

export const DEFAULT_MAX_STRING = 300

export function clipString(s: string, max: number = DEFAULT_MAX_STRING): string {
  const cleaned = s.replace(CONTROL_RE, ' ')
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned
}

/** 字符串层的安全化：固定参数名 + userinfo 脱敏 → 丢弃查询串 → 去控制字符 → 限长。 */
export function safeString(s: string, max: number = DEFAULT_MAX_STRING): string {
  return clipString(redactText(s).replace(URL_QUERY_RE, '$1?…'), max)
}

/**
 * 深度遍历：字符串过 safeString；键名敏感的字符串值整值打码；数组与普通对象递归；其余原样。
 * 不 mutate 入参。类实例（Date 等）按普通对象展开，MCP 出参本就只该是纯数据。
 */
export function redactDeep<T>(value: T, maxString: number = DEFAULT_MAX_STRING): T {
  if (typeof value === 'string') return safeString(value, maxString) as T
  if (Array.isArray(value)) return value.map(v => redactDeep(v, maxString)) as T
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const key = k.replace(/[-_]/g, '')
      out[k] = typeof v === 'string' && SENSITIVE_KEY_RE.test(key) ? '***' : redactDeep(v, maxString)
    }
    return out as T
  }
  return value
}
