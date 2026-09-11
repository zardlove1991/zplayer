// packages/shared/src/video/site-probe.ts
// 贴 URL 智能装源的探测层（Stremio addon manifest 式安装体验，设计：docs/FEATURE-CW-CALENDAR-SOURCE-PROBE-DESIGN.md §三）。
// 原则：**探测即正式逻辑**——直接 createAdapter(探测 Site) 调 getCategories()，解析与正式使用
// 100% 同源零漂移；探测通过 ⇒ 保存后必然可用。
// 判据注意（AGENTS 教训）：非 2xx 时平台 client resolve 不 reject，经 adapter 解析后表现为
// 「0 分类」，与真非 CMS 响应同终态——所以成功判据是 categories.length > 0，这就够了：
// 一个 403/502 错误页解析不出分类，本来就不可用。

import type { CmsCategory, CmsVideo } from './adapters/types'
import { createAdapter } from './adapters/factory'
import { describeHttpError, isHttpError } from '../core/http-error'
import type { Site } from './stores/site'

export type ProbeableType = Exclude<Site['type'], 'bilibili'>

export interface ProbeAttempt {
  type: ProbeableType
  /** 同一类型的探测形态区分（t3-alist 的 ext=url / ext=json-server 两种） */
  form?: string
  ok: boolean
  ms: number
  categoryCount?: number
  /** 失败原因单行摘要（已是截断后的 message，供 UI 直接展示） */
  error?: string
}

export interface ProbeWinner {
  type: ProbeableType
  form?: string
  /** 探测验证时用的 ext —— 保存时必须原样写入 Site.ext（alist 两种形态/appys-v2 的 api 就是
   * ext，丢掉 ext = 探测通过但保存即废源）。无 ext 形态为 undefined。 */
  ext?: string
  categories: CmsCategory[]
  /** 分类首项的样例片单（≤6 条；拉取失败为空数组，不影响 winner 资格） */
  sample: CmsVideo[]
  ms: number
}

export interface ProbeResult {
  url: string
  attempts: ProbeAttempt[]
  /** 按 categoryCount 降序、同分按 ms 升序，最多 3 个 */
  winners: ProbeWinner[]
  elapsedMs: number
}

interface AttemptSpec {
  type: ProbeableType
  form?: string
  ext?: string
}

/** URL 校验：仅 http/https；拒绝 localhost/环回/私网/保留段/.local（自动探测流禁内网，
 *  手动表单保留兜底）。无 scheme 自动补 https://；首尾空白与包裹引号剥除。 */
/** IPv4 保留段判定，返回拒绝原因；非点分四段或公网返回 null。 */
function reservedIPv4Reason(host: string): string | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null
  const [a, b, c, d] = host.split('.').map(Number)
  if ([a, b, c, d].some(n => Number.isNaN(n) || n > 255)) {
    return `非法 IP 地址：${host}`
  }
  const isReserved
    = a === 0 // 0.0.0.0/8（含 0.0.0.0）
    || a === 10 // 10/8
    || a === 127 // 环回
    || (a === 100 && b >= 64 && b <= 127) // CGNAT 100.64/10
    || (a === 169 && b === 254) // 链路本地
    || (a === 172 && b >= 16 && b <= 31) // 172.16/12
    || (a === 192 && b === 168) // 192.168/16
  return isReserved ? `拒绝内网/保留地址：${host}` : null
}

export function normalizeProbeTarget(raw: string): { ok: true, url: string } | { ok: false, reason: string } {
  const trimmed = raw.trim().replace(/^["']+|["']+$/g, '')
  if (!trimmed) return { ok: false, reason: '请输入源地址' }
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return { ok: false, reason: '不是合法的 URL' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `仅支持 http/https（收到 ${url.protocol.replace(':', '')}）` }
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, reason: `拒绝内网/本机域名：${host}` }
  }
  // IPv4-mapped IPv6（[::ffff:x] 形态）：不剥前缀复检的话，环回/私网/云 metadata 可经此
  // 绕过全部防护。实测 Node/Chromium 把 hostname 序列化为**十六进制**（::ffff:7f00:1），
  // 点分形态（::ffff:127.0.0.1）也要兼容，两种都还原成 IPv4 走保留段复检。
  if (host.startsWith('::ffff:')) {
    const tail = host.slice('::ffff:'.length)
    let v4: string | null = null
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(tail)) {
      v4 = tail
    } else {
      const hex = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i)
      if (hex) {
        const hi = Number.parseInt(hex[1], 16)
        const lo = Number.parseInt(hex[2], 16)
        v4 = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
      }
    }
    if (v4) {
      const reason = reservedIPv4Reason(v4)
      if (reason) return { ok: false, reason: `拒绝内网/本机 IPv6（${reason}）` }
    }
  } else if (/^::1$|^::$/.test(host) || host.startsWith('fe80:') || /^(fc|fd)[0-9a-f]{2}:/.test(host)) {
    return { ok: false, reason: `拒绝内网/本机 IPv6：${host}` }
  }
  const v4Reason = reservedIPv4Reason(host)
  if (v4Reason) return { ok: false, reason: v4Reason }
  return { ok: true, url: url.toString() }
}

/** 重复安装检测（UI 确认前调用；url 归一化去掉尾斜杠再比对） */
export function findExistingSite(sites: Site[], url: string, type: ProbeableType): Site | undefined {
  const norm = url.replace(/\/+$/, '')
  return sites.find(s => s.type === type && s.url.replace(/\/+$/, '') === norm)
}

/** 站名建议：CMS 响应拿不到站名（ac=class 无该字段），hostname 清洗 + 用户可改。 */
export function suggestSiteName(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host.replace(/^(www|api|vod|cj|caiji|my|m)\./i, '').replace(/\.[a-z]{2,6}$/, '') || host
  } catch {
    return '自定义源'
  }
}

function buildAttemptSpecs(url: string): AttemptSpec[] {
  return [
    { type: 't1' },
    { type: 't0' },
    { type: 't4-drpyjs0' },
    { type: 't4-catvod' },
    { type: 't4-drpys', ext: '' },
    // appys-v2 的 api 就是 ext（type1/type2 由 ext 是否含 .vod 自行分流），单次探测即可
    { type: 't3-appys-v2', ext: url, form: 'ext=url' },
    // alist 两种部署形态：ext 指向配置文件 vs ext 直写 server JSON
    { type: 't3-alist', ext: url, form: 'ext=url(配置)' },
    { type: 't3-alist', ext: JSON.stringify({ server: url }), form: 'ext=json(server)' },
  ]
}

function attemptKey(spec: AttemptSpec): string {
  return `${spec.type}:${spec.form ?? ''}`
}

export interface ProbeOptions {
  /** 单 attempt 超时（底舱 client 各有默认超时，这里是探测层的软超时） */
  timeoutMs?: number
  /** 同域并发上限（防 WAF 连锁封） */
  concurrency?: number
  /** 总预算：到点后未开始的 attempt 记 skipped */
  budgetMs?: number
}

/**
 * 探测主流程：并发逐 attempt 调 getCategories()，一旦出现可用结果即停止排队
 * （降低对目标站的压力；已 in-flight 的正常跑完，可能带来多个 winner 供用户选）。
 * 本函数无副作用不写 store；调用方持 in-flight 锁。
 */
export async function probeSite(rawUrl: string, opts: ProbeOptions = {}): Promise<ProbeResult> {
  const target = normalizeProbeTarget(rawUrl)
  if (!target.ok) throw new Error(target.reason)
  const url = target.url

  const timeoutMs = opts.timeoutMs ?? 6000
  const concurrency = Math.max(1, opts.concurrency ?? 3)
  const budgetMs = opts.budgetMs ?? 10000

  const startedAt = Date.now()
  const deadline = startedAt + budgetMs
  const specs = buildAttemptSpecs(url)
  const attempts: ProbeAttempt[] = []
  // okResults 与 attempts 分离：attempt 面向 UI（不带 cats 大对象），winners 需要完整分类
  const okResults = new Map<string, { spec: AttemptSpec, categories: CmsCategory[], ms: number }>()
  let cursor = 0

  async function runAttempt(spec: AttemptSpec): Promise<ProbeAttempt> {
    const t0 = Date.now()
    try {
      const adapter = createAdapter({ id: '__probe__', name: 'probe', url, type: spec.type, enabled: true, ext: spec.ext })
      const cats = await adapter.getCategories!()
      // t3-alist 特例：getCategories 是硬编码的虚拟分类（[{default}]），
      // 死服务器也「成功」——可用性必须用 getVideoList 真打一次服务器验证，
      // 否则任何 URL 都会被误识别为 alist（违反「探测通过 ⇒ 保存后可用」）
      if (spec.type === 't3-alist') {
        const list = await adapter.getVideoList!('default', 1)
        const ms = Date.now() - t0
        if (list.list.length > 0) {
          okResults.set(attemptKey(spec), { spec, categories: cats, ms })
          return { type: spec.type, form: spec.form, ok: true, ms, categoryCount: cats.length }
        }
        return { type: spec.type, form: spec.form, ok: false, ms, error: 'alist 服务器无法列出内容（server 不通或根目录为空）' }
      }
      const ms = Date.now() - t0
      if (cats.length > 0) {
        okResults.set(attemptKey(spec), { spec, categories: cats, ms })
        return { type: spec.type, form: spec.form, ok: true, ms, categoryCount: cats.length }
      }
      return { type: spec.type, form: spec.form, ok: false, ms, error: '响应成功但无分类（非 CMS 源）' }
    } catch (e) {
      const ms = Date.now() - t0
      // HttpError 优先取 raw（真实原因），避免 message 里的 URL 吃满截断预算
      const raw = isHttpError(e)
        ? `${e.kind}${e.status != null ? ` HTTP ${e.status}` : ''}：${e.raw || e.message}`
        : describeHttpError(e)
      return { type: spec.type, form: spec.form, ok: false, ms, error: raw.slice(0, 80) }
    }
  }

  /** 软超时：到点以 timeout attempt 结束（底层请求由各 client 自身默认超时自行终止） */
  function withTimeout(p: Promise<ProbeAttempt>, spec: AttemptSpec, ms: number): Promise<ProbeAttempt> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve({ type: spec.type, form: spec.form, ok: false, ms, error: `timeout（>${ms}ms）` })
      }, ms)
      p.then(
        (v) => { clearTimeout(timer); resolve(v) },
        () => { clearTimeout(timer); resolve({ type: spec.type, form: spec.form, ok: false, ms, error: '探测异常' }) },
      )
    })
  }

  async function worker(): Promise<void> {
    while (cursor < specs.length) {
      const remaining = deadline - Date.now()
      if (remaining <= 0 || okResults.size > 0) break
      const spec = specs[cursor++]
      const attempt = await withTimeout(runAttempt(spec), spec, Math.min(timeoutMs, remaining))
      attempts.push(attempt)
    }
    // 收尾：队列里剩下的按中断原因记 skipped
    while (cursor < specs.length) {
      const spec = specs[cursor++]
      attempts.push({
        type: spec.type,
        form: spec.form,
        ok: false,
        ms: 0,
        error: okResults.size > 0 ? 'skipped：已有可用结果' : 'skipped：探测预算耗尽',
      })
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, specs.length) }, worker))

  // winners：categoryCount 降序、同分 ms 升序，最多 3 个；各自补样例（失败为空不回滚资格）
  const winners: ProbeWinner[] = []
  const ranked = [...okResults.values()]
    .sort((a, b) => b.categories.length - a.categories.length || a.ms - b.ms)
    .slice(0, 3)
  for (const w of ranked) {
    let sample: CmsVideo[] = []
    try {
      const adapter = createAdapter({ id: '__probe__', name: 'probe', url, type: w.spec.type, enabled: true, ext: w.spec.ext })
      const fetcher = adapter.getVideoList!(w.categories[0].id, 1)
      const list = await Promise.race([
        fetcher,
        new Promise<null>(resolve => setTimeout(() => resolve(null), timeoutMs)),
      ])
      sample = (list?.list || []).slice(0, 6)
    } catch {
      sample = []
    }
    winners.push({ type: w.spec.type, form: w.spec.form, ext: w.spec.ext, categories: w.categories, sample, ms: w.ms })
  }

  return { url, attempts, winners, elapsedMs: Date.now() - startedAt }
}

/** 全失败摘要：按 attempt 顺序逐行，供 UI 折叠展示 */
export function summarizeProbeFailure(result: ProbeResult): string[] {
  return result.attempts
    .filter(a => !a.ok)
    .map((a) => {
      const label = a.form ? `${a.type}(${a.form})` : a.type
      return `${label}: ${a.error ?? '未知原因'}（${a.ms}ms）`
    })
}
