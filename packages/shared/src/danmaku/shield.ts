/**
 * 弹幕屏蔽规则 —— 纯函数匹配器（批次 B；蓝本 Kazumi danmaku_shield_repository 的
 * 规则校验思想，同步域部分后置：LWW/墓碑合并等 sync 语义本批不做，仅本地持久化）。
 *
 * 规则形态：{ pattern, kind: 'text' | 'regex', enabled }
 * - text：不区分大小写的子串匹配（覆盖绝大多数「屏蔽某个词」场景，无转义心智负担）
 * - regex：不区分大小写的正则（new RegExp(pattern, 'i')）；添加时经 validateShieldPattern
 *   校验，匹配期再 try/catch 兜底跳过（防手改 localStorage 塞进非法正则炸播放页）
 * - 空规则 / disabled 规则在 createShieldMatcher 里直接剔除，无生效规则时返回 null，
 *   调用方走零开销快路径。
 */
import type { DanmakuItem } from './types'

export interface DanmakuShieldRule {
  /** 稳定 id（列表 key / 删除定位） */
  id: string
  /** 匹配模式内容 */
  pattern: string
  /** text=原文子串 / regex=正则 */
  kind: 'text' | 'regex'
  /** 行内启停（关掉的规则保留在列表里不参与匹配） */
  enabled: boolean
}

/** 校验规则。返回 null=合法；否则为可展示给用户的错误文案。 */
export function validateShieldPattern(
  pattern: string,
  kind: DanmakuShieldRule['kind'],
): string | null {
  if (!pattern.trim()) return '规则内容不能为空'
  // 长度上限（ReDoS 启发式防线）：超长正则本身即滥用信号，正常屏蔽词远短于此；
  // 嵌套量词灾难回溯是更深的已知边界（见批次 B 审核记录），Worker+超时防护后置
  if (pattern.length > 128) return '规则过长（≤128 字符）'
  if (kind === 'regex') {
    try {
      void new RegExp(pattern, 'i')
      return null
    }
    catch (e) {
      return `正则不合法：${(e as Error).message}`
    }
  }
  return null
}

/**
 * 预编译匹配器工厂。无生效规则时返回 null（调用方跳过过滤）。
 * 正则按 pattern 缓存编译；非法正则（绕过校验进入 store 的）静默跳过并 warn。
 */
export function createShieldMatcher(
  rules: DanmakuShieldRule[],
): ((text: string) => boolean) | null {
  const active = rules.filter(r => r.enabled && r.pattern.trim())
  if (!active.length) return null

  const regexCache = new Map<string, RegExp | null>()
  const compile = (pattern: string): RegExp | null => {
    if (!regexCache.has(pattern)) {
      try {
        regexCache.set(pattern, new RegExp(pattern, 'i'))
      }
      catch (e) {
        console.warn(`[danmaku-shield] 非法正则规则已跳过: ${pattern} (${(e as Error).message})`)
        regexCache.set(pattern, null)
      }
    }
    return regexCache.get(pattern) ?? null
  }

  const texts = active
    .filter(r => r.kind === 'text')
    .map(r => r.pattern.toLowerCase())
  const regexes = active
    .filter(r => r.kind === 'regex')
    .map(r => compile(r.pattern))
    .filter((r): r is RegExp => !!r)

  return (text: string) => {
    const lower = text.toLowerCase()
    if (texts.some(t => lower.includes(t))) return true
    return regexes.some(re => re.test(text))
  }
}

/** 应用屏蔽规则：返回未被命中的弹幕（新数组，条目引用复用，入参不动）。 */
export function applyDanmakuShield(
  items: DanmakuItem[],
  rules: DanmakuShieldRule[],
): DanmakuItem[] {
  const matcher = createShieldMatcher(rules)
  if (!matcher) return items
  return items.filter(item => !matcher(item.text))
}
