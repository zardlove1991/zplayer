/**
 * 规则引擎诊断通道（批次 D，novel / comic rule-based 引擎共用）。
 * 形态照 Miru 扩展日志窗口：net 事件即时推送（每次 HTTP 可见），操作结束聚合一条
 * summary（时长 + 字段未命中计数 top）——未命中按 key 计数合并不逐条推，防一次
 * 搜索解析上百条目把环形缓冲刷穿。桌面「源诊断」面板订阅实时渲染。
 *
 * 事件流是内存环形（300 条）会话级诊断，不持久化、不进 sync。
 */

export type RuleDiagDomain = 'novel' | 'comic'
export type RuleDiagKind = 'net' | 'summary' | 'error'

export interface RuleDiagEvent {
  id: number
  t: number
  domain: RuleDiagDomain
  /** adapter key（ruleKeyFromOrigin 形态） */
  source: string
  sourceName: string
  /** search / detail / content / chapters / rank / category / home / pages … */
  op: string
  kind: RuleDiagKind
  message: string
  /** 耗时（net=单请求；summary=整个操作） */
  ms?: number
}

const RING_MAX = 300
const ring: RuleDiagEvent[] = []
let seq = 0
const subs = new Set<(e: RuleDiagEvent) => void>()

function pushRuleDiag(e: Omit<RuleDiagEvent, 'id' | 't'>): void {
  const evt: RuleDiagEvent = { ...e, id: ++seq, t: Date.now() }
  ring.push(evt)
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX)
  for (const fn of subs) {
    try { fn(evt) }
    catch { /* 订阅方异常不影响引擎 */ }
  }
}

export function getRuleDiagEvents(): RuleDiagEvent[] {
  return ring.slice()
}

export function subscribeRuleDiag(fn: (e: RuleDiagEvent) => void): () => void {
  subs.add(fn)
  return () => { subs.delete(fn) }
}

/** 测试隔离 + 面板「清空」 */
export function clearRuleDiag(): void {
  ring.length = 0
}

// ─── engine 侧 session（聚合未命中，操作结束成一条 summary） ───────────────────

export interface RuleDiagSession {
  domain: RuleDiagDomain
  source: string
  sourceName: string
  op: string
  startedAt: number
  misses: Map<string, number>
}

export function beginRuleDiag(meta: {
  domain: RuleDiagDomain
  source: string
  sourceName: string
  op: string
}): RuleDiagSession {
  return { ...meta, startedAt: Date.now(), misses: new Map() }
}

/** 记一次未命中（选择器未命中 / attr 空 / 正则未匹配 / 图片被过滤等，key 自描述）。无活跃 session 时 no-op。 */
export function diagNote(s: RuleDiagSession | null, key: string): void {
  if (!s) return
  s.misses.set(key, (s.misses.get(key) || 0) + 1)
}

/** 单次网络请求事件（URL 打尾不记 host 全文，成功 detail 可带字节量/状态）。无 session 不推。 */
export function diagNet(
  s: RuleDiagSession | null,
  url: string,
  ms: number,
  ok: boolean,
  detail?: string,
): void {
  if (!s) return
  const tail = url.replace(/^https?:\/\/[^/]+/, '').slice(0, 80) || '/'
  pushRuleDiag({
    domain: s.domain, source: s.source, sourceName: s.sourceName, op: s.op, kind: 'net',
    message: `${ok ? '✓' : '✗'} ${tail}${ok && detail ? ` (${detail})` : !ok && detail ? ` ${detail}` : ''}`,
    ms,
  })
}

/** 操作收尾：ok=false 时 kind=error。summary 带未命中 top6 计数。 */
export function endRuleDiag(s: RuleDiagSession, ok: boolean, detail: string): void {
  const ms = Date.now() - s.startedAt
  const misses = [...s.misses.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([k, n]) => `${k}×${n}`).join('；')
  pushRuleDiag({
    domain: s.domain, source: s.source, sourceName: s.sourceName, op: s.op,
    kind: ok ? 'summary' : 'error',
    message: `${detail}${misses ? `｜未命中: ${misses}` : ''}`,
    ms,
  })
}

/** 测试隔离 */
export function resetRuleDiagForTests(): void {
  ring.length = 0
  seq = 0
  subs.clear()
}
