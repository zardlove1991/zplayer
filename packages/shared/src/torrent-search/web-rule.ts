// packages/shared/src/torrent-search/web-rule.ts
// 纸鸢磁力（kiteyuan/magnet-search）规则引擎子集：按「网页源（web）」规则抓取磁力站。
// 规则清单不进公开仓库——由私有聚合插件（zplayer-plugin）分发，主仓库只有引擎。
//
// 格式对齐纸鸢磁力 reference.md：
// - %SearchKey%/%Page% 模板；GET/POST + payloadTemplate；headers 缺省补 Chrome UA + zh-CN。
// - html：listPointer CSS + itemFields src CSS + action text/attr:*（相对 href 自动拼 baseURL）；
//   json：listPointer 点路径 + itemFields src 点路径 + action value。
// - template 后处理：%value% 原值 / %btih% 提取 infohash（32 位 hex 实为 base32）。
// - 两跳 nextStep 懒解析（复制/下载时才抓详情页）。
//
// 错误统一 TorrentSearchError（config/http/network/parse）。
// 与 client.ts 有模块环（双方只在函数体内互调，ESM live-binding 安全）。

import { parse } from 'node-html-parser'
import { formatDisplayDatetime, formatUnixDatetime, normalizeHttpBaseUrl, proxyUrl, useHttpClient } from '../core'
import { TorrentSearchError, normalizeInfohash, parseMagnetInfohash } from './client'
import type { TorrentEngineField, TorrentEngineParser, TorrentEngineRule, TorrentSearchResult } from './types'

const WEB_RULE_DEFAULT_HEADERS: Record<string, string> = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
  'accept-language': 'zh-CN,zh;q=0.9',
}

/** 每源结果截断 */
const WEB_MAX_RESULTS = 30
const WEB_RULE_TIMEOUT = 20_000
const WEB_NEXT_STEP_TIMEOUT = 10_000

/** 点路径取值（data.list.0.hashInfo 形态） */
function getByPath(obj: unknown, dotPath: string): unknown {
  if (!obj || !dotPath) return undefined
  return dotPath.split('.').reduce<any>((acc, key) => (acc == null ? undefined : acc[key]), obj)
}

/** 值里提取 infohash：先 40 hex 再 32 base32（先长后短防截断） */
function btihFromValue(raw: string): string | null {
  const s = String(raw ?? '')
  const m40 = s.match(/[0-9a-fA-F]{40}/)
  if (m40) {
    const n = normalizeInfohash(m40[0])
    if (n) return n
  }
  const m32 = s.match(/[A-Za-z2-7]{32}(?![A-Za-z2-7])/)
  if (m32) {
    const n = normalizeInfohash(m32[0])
    if (n) return n
  }
  return null
}

/** template 后处理：%value% 原值 / %btih% 提取的 infohash */
function applyFieldTemplate(field: TorrentEngineField, raw: string): string {
  if (!field.template) return raw
  const btih = btihFromValue(raw)
  // 替换值用函数形态（raw/btih 可能含 $ 等 replace 特殊模式字符，字符串形态会被 $&/$` 二次展开）
  return field.template.replace(/%value%/gi, () => raw).replace(/%btih%/gi, () => btih ?? '')
}

/** JSON 标题去高亮/去标签 */
function stripHighlightTags(s: string): string {
  return String(s ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
}

/** 文本体积 → bytes（'663MB'/'4.4 GB'；纯数字按 bytes；无法解析返回 undefined） */
export function parseSizeText(input: string): number | undefined {
  const s = String(input ?? '').replace(/,/g, '')
  const withUnit = s.match(/([\d.]+)\s*(kib|mib|gib|tib|kb|mb|gb|tb|b)\b/i)
  if (withUnit) {
    const n = Number(withUnit[1])
    if (Number.isFinite(n) && n > 0) {
      const units: Record<string, number> = {
        b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4,
        kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4,
      }
      return Math.round(n * (units[withUnit[2].toLowerCase()] ?? 1))
    }
  }
  if (/^\s*[\d.]+\s*$/.test(s)) {
    const n = Number(s)
    return Number.isFinite(n) && n > 0 ? n : undefined
  }
  return undefined
}

// ─────────────────────────── 请求构造 ───────────────────────────

/** 搜索 URL 模板展开（%SearchKey% encodeURIComponent、%Page% 页码；相对拼 baseURL，绝对原样） */
export function expandSearchUrl(rule: TorrentEngineRule, baseURL: string, kw: string, page = 1): string {
  const keyword = kw.trim()
  if (!keyword) throw new TorrentSearchError('搜索关键词不能为空', 'config')
  const path = rule.searchPath
    .replace(/%SearchKey%/gi, () => encodeURIComponent(keyword))
    .replace(/%Page%/gi, () => String(Math.max(1, page)))
  try {
    return new URL(path, normalizeHttpBaseUrl(baseURL, { emptyMessage: '网页源地址未配置' })).href
  }
  catch (err) {
    throw new TorrentSearchError(err instanceof TorrentSearchError ? err.message : '网页源地址无效', 'config')
  }
}

/** 两跳 URL：nextStep.request.url 的 %detailLink% → 首跳链接；无模板直接用链接 */
function expandNextStepUrl(next: TorrentEngineParser['nextStep'], detailLink: string): string {
  const tpl = next?.request?.url?.trim()
  if (!tpl || tpl === '%detailLink%') return detailLink
  return tpl.replace(/%detailLink%/gi, () => detailLink)
}

// ─────────────────────────── 响应与字段解析 ───────────────────────────

/** 响应体归一：json 模式下 data 可能已是对象（desktop fetch 自动解析）或字符串（代理链），统一兜底 */
function normalizeResponseBody(data: unknown, responseType: 'html' | 'json'): string | Record<string, unknown> {
  if (responseType === 'json') {
    if (typeof data === 'string') {
      try {
        return JSON.parse(data)
      }
      catch {
        // JSON 引擎收到非 JSON（HTML 错误页/空体 = 域名劫持或死源）→ parse 错误如实上抛，
        // 不静默空结果（回退可观察：源状态 chip 显「失败」而非误导性的「0 条」）
        throw new TorrentSearchError('返回内容不是合法 JSON（可能被站点劫持到错误页）', 'parse')
      }
    }
    return (data && typeof data === 'object') ? (data as Record<string, unknown>) : ''
  }
  return typeof data === 'string' ? data : ''
}

/** html 列表项提取；无 listPointer 视为坏规则（parse） */
function pickHtmlItems(root: ReturnType<typeof parse>, listPointer?: string): Array<ReturnType<typeof parse>> {
  if (!listPointer?.trim()) {
    throw new TorrentSearchError('网页源规则缺少 listPointer（HTML 响应）', 'parse')
  }
  return root.querySelectorAll(listPointer)
}

/** json 列表项提取（listPointer 点路径；缺省 = 整个响应即数组） */
function pickJsonItems(data: unknown, listPointer?: string): unknown[] {
  if (!listPointer?.trim()) return Array.isArray(data) ? data : []
  const hit = getByPath(data, listPointer.trim())
  // listPointer 配置了但落空（嵌套路径写错）= 规则错误，与「合法空列表」区分——parse 如实上抛
  if (hit === undefined) throw new TorrentSearchError(`JSON 引擎 listPointer 落空（${listPointer}），请检查规则`, 'parse')
  return Array.isArray(hit) ? hit : []
}

/** html 字段提取：src CSS 在列表项内解析；action text/attr:*；href/src 相对链接自动拼 baseURL */
function extractHtmlField(el: ReturnType<typeof parse>, field: TorrentEngineField, baseURL: string): string | undefined {
  const target = field.src?.trim() ? el.querySelector(field.src.trim()) : el
  if (!target) return undefined
  const action = field.action ?? 'text'
  if (action === 'text') return (target.textContent ?? '').trim()
  if (action.startsWith('attr:')) {
    const name = action.slice(5).trim()
    let value = target.getAttribute(name) ?? undefined
    // href/src 相对链接自动拼 baseURL（magnet:/javascript: 等 scheme 原样；//host 继承 base 协议）
    if (value && (name === 'href' || name === 'src') && !/^[a-z][a-z0-9+.-]*:/i.test(value) && !value.startsWith('#')) {
      try {
        value = new URL(value, baseURL).href
      }
      catch {
        // 保底原样返回
      }
    }
    return value ?? undefined
  }
  return undefined
}

/** 统一字段读取：html 用选择器、json 用点路径；json 标题去高亮标记；空值统一 undefined */
function readField(
  item: ReturnType<typeof parse> | unknown,
  field: TorrentEngineField | undefined,
  responseType: 'html' | 'json',
  baseURL: string,
): string | undefined {
  if (!field?.src) return undefined
  const raw = responseType === 'json'
    ? getByPath(item, field.src)
    : extractHtmlField(item as ReturnType<typeof parse>, field, baseURL)
  const text = raw == null ? '' : String(raw)
  if (!text.trim()) return undefined
  return responseType === 'json' ? stripHighlightTags(text) : text
}

/** 列表项 → TorrentSearchResult（纸鸢磁力有效性底线：至少要有标题） */
function buildResult(
  item: ReturnType<typeof parse> | unknown,
  parser: TorrentEngineParser,
  ctx: { baseURL: string, sourceId: string, sourceName: string },
): TorrentSearchResult | null {
  const responseType = parser.responseType === 'json' ? 'json' : 'html'
  const name = readField(item, parser.itemFields.title, responseType, ctx.baseURL)
  if (!name) return null
  const magnetRaw = readField(item, parser.itemFields.magnet, responseType, ctx.baseURL)
  const magnet = magnetRaw && /^magnet:/i.test(applyFieldTemplate(parser.itemFields.magnet, magnetRaw))
    ? applyFieldTemplate(parser.itemFields.magnet, magnetRaw)
    : undefined
  const infoHashRaw = readField(item, parser.itemFields.infoHash, responseType, ctx.baseURL)
  let infoHash = infoHashRaw ? (normalizeInfohash(applyFieldTemplate(parser.itemFields.infoHash, infoHashRaw)) ?? undefined) : undefined
  if (!infoHash && magnet) infoHash = parseMagnetInfohash(magnet) ?? undefined
  const sizeRaw = readField(item, parser.itemFields.size, responseType, ctx.baseURL)
  const size = sizeRaw == null
    ? undefined
    : (Number.isFinite(Number(sizeRaw)) ? Number(sizeRaw) : parseSizeText(sizeRaw))
  const dateRaw = readField(item, parser.itemFields.date, responseType, ctx.baseURL)
  let publishedAt: string | undefined
  if (dateRaw) {
    // 纯数字按时间戳解：10 位秒 / 13 位毫秒；其余（RFC3339/RFC822/文本）走 formatDisplayDatetime
    const ts = /^\d{10}$/.test(dateRaw)
      ? Number(dateRaw)
      : (/^\d{13}$/.test(dateRaw) ? Math.floor(Number(dateRaw) / 1000) : NaN)
    publishedAt = Number.isFinite(ts) ? formatUnixDatetime(ts) : formatDisplayDatetime(dateRaw)
  }
  const detailLinkRaw = readField(item, parser.itemFields.detailLink, responseType, ctx.baseURL)
  const pageUrl = detailLinkRaw && /^https?:\/\//i.test(detailLinkRaw) ? detailLinkRaw : undefined
  const seedersRaw = readField(item, parser.itemFields.seeders, responseType, ctx.baseURL)
  // seeders=0 是真实做种数（如死种），不能被 `|| undefined` 吞成未知
  const seedersNum = seedersRaw == null ? NaN : Number(seedersRaw)
  const seeders = Number.isFinite(seedersNum) && seedersNum >= 0 ? seedersNum : undefined
  const next = parser.nextStep
  const key = infoHash ?? `${ctx.sourceId}|${magnet ?? pageUrl ?? name}`
  return {
    key,
    name,
    sourceId: ctx.sourceId,
    sourceName: ctx.sourceName,
    magnetURI: magnet,
    infoHash,
    size,
    seeders,
    publishedAt,
    pageUrl,
    downloadable: Boolean(magnet || infoHash || (next && pageUrl)),
  }
}

// ─────────────────────────── 搜索与两跳懒解析 ───────────────────────────

/** 单次抓取（GET/POST + payload；headers 缺省补 Chrome UA） */
async function fetchWebText(
  url: string,
  opts: {
    method?: 'GET' | 'POST'
    headers?: Record<string, string>
    payloadType?: 'json' | 'form'
    payloadTemplate?: string
    kw?: string
    /** 页码（payloadTemplate 的 %Page% 展开）；缺省 1 */
    page?: number
    /** 响应形态（决定 data 归一策略）；缺省 html */
    responseType?: 'html' | 'json'
    timeout?: number
  },
): Promise<string | Record<string, unknown>> {
  const method = (opts.method ?? 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET'
  // rule headers 里的 %SearchKey% 展开（referer 是 URL，用编码形态，与 expandSearchUrl 同语义）
  const ruleHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(opts.headers ?? {})) {
    ruleHeaders[k] = String(v).replace(/%SearchKey%/gi, () => encodeURIComponent(opts.kw?.trim() ?? ''))
  }
  const headers = { ...WEB_RULE_DEFAULT_HEADERS, ...ruleHeaders }
  let data: string | undefined
  if (method === 'POST') {
    const tpl = opts.payloadTemplate?.trim()
    if (!tpl) throw new TorrentSearchError('POST 规则缺少 payloadTemplate', 'config')
    // POST body 里的关键词要「原文」而非 URL 编码（form 由 URLSearchParams 统一编码一次、
    // json 上游按原文匹配）；含引号/反斜杠的关键词用 JSON.stringify 的内层转义防破坏模板结构
    const rawKw = opts.kw?.trim() ?? ''
    const jsonSafeKw = JSON.stringify(rawKw).slice(1, -1)
    const filled = tpl
      .replace(/%SearchKey%/gi, () => jsonSafeKw)
      .replace(/%Page%/gi, () => String(opts.page ?? 1))
    if (opts.payloadType === 'form') {
      let obj: Record<string, unknown>
      try {
        obj = JSON.parse(filled)
      }
      catch {
        throw new TorrentSearchError('payloadTemplate 不是合法 JSON（form 形态）', 'config')
      }
      data = new URLSearchParams(Object.entries(obj).map(([k, v]) => [k, String(v)])).toString()
      if (!headers['content-type']) headers['content-type'] = 'application/x-www-form-urlencoded'
    }
    else {
      data = filled
      if (!headers['content-type']) headers['content-type'] = 'application/json'
    }
  }
  let res
  try {
    res = await useHttpClient().request<string>({
      url: proxyUrl(url),
      method,
      headers,
      data,
      timeout: opts.timeout ?? WEB_RULE_TIMEOUT,
    })
  }
  catch (err) {
    throw new TorrentSearchError(err instanceof Error ? err.message : '搜索请求失败', 'network', { body: err })
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new TorrentSearchError(`站点异常（HTTP ${res.statusCode}）`, 'http', { statusCode: res.statusCode, body: res.data })
  }
  return normalizeResponseBody(res.data, opts.responseType ?? 'html')
}

/** 网页源搜索主链：模板展开 → 抓取 → 列表解析 → 归一化（每源截 WEB_MAX_RESULTS 条） */
export async function searchWeb(
  config: { rule: TorrentEngineRule, baseURL: string, sourceId: string, sourceName: string },
  kw: string,
  options: { timeout?: number, page?: number } = {},
): Promise<TorrentSearchResult[]> {
  const rule = config.rule
  if (!rule?.parser?.itemFields) {
    throw new TorrentSearchError('网页源缺少规则（插件清单缺失或坏源）', 'config')
  }
  const responseType = rule.parser.responseType === 'json' ? 'json' : 'html'
  const url = expandSearchUrl(rule, config.baseURL, kw, options.page ?? 1)
  const body = await fetchWebText(url, {
    method: rule.method,
    headers: rule.headers,
    payloadType: rule.payloadType,
    payloadTemplate: rule.payloadTemplate,
    kw,
    page: options.page ?? 1,
    responseType,
    timeout: options.timeout ?? WEB_RULE_TIMEOUT,
  })
  let items: unknown[]
  if (responseType === 'json') {
    items = pickJsonItems(body, rule.parser.listPointer)
  }
  else {
    // 空体（站点失效/被拦截）如实报 parse 错，不静默 0 条（回退可观察）
    if (typeof body !== 'string' || !body.trim()) throw new TorrentSearchError('站点返回空内容（可能已失效或被拦截）', 'parse')
    items = pickHtmlItems(parse(body), rule.parser.listPointer)
  }
  const ctx = { baseURL: config.baseURL, sourceId: config.sourceId, sourceName: config.sourceName }
  const results: TorrentSearchResult[] = []
  for (const item of items) {
    const result = buildResult(item, rule.parser, ctx)
    if (result) results.push(result)
    if (results.length >= WEB_MAX_RESULTS) break
  }
  return results
}

/** 两跳懒解析：详情页整文档作用域提取 magnet（无 nextStep/无 pageUrl 返回 null；失败如实返回 null） */
export async function resolveWebMagnet(
  config: { rule: TorrentEngineRule, baseURL: string },
  result: Pick<TorrentSearchResult, 'pageUrl'>,
  options: { timeout?: number } = {},
): Promise<string | null> {
  const next = config.rule?.parser?.nextStep
  if (!next?.parser?.itemFields || !result.pageUrl) return null
  const url = expandNextStepUrl(next, result.pageUrl)
  let body: string | Record<string, unknown>
  try {
    body = await fetchWebText(url, {
      method: next.request?.method,
      headers: next.request?.headers ?? config.rule.headers,
      payloadType: next.request?.payloadType,
      payloadTemplate: next.request?.payloadTemplate,
      responseType: next.parser.responseType === 'json' ? 'json' : 'html',
      timeout: options.timeout ?? WEB_NEXT_STEP_TIMEOUT,
    })
  }
  catch {
    return null
  }
  const responseType = next.parser.responseType === 'json' ? 'json' : 'html'
  const magnet = readField(
    responseType === 'json' ? body : parse(body as string),
    next.parser.itemFields.magnet,
    responseType,
    config.baseURL,
  )
  return magnet && /^magnet:/i.test(magnet) ? magnet : null
}

// ─────────────────────────── 纸鸢磁力规则导入转换 ───────────────────────────

/** 纸鸢磁力原始 stepConfig → 引擎规则（展平 stepConfig.request/parser；nextStep 原样保留） */
export function normalizeTorrentEngineRule(engineUrl: string, stepConfig: unknown): TorrentEngineRule | null {
  const sc = stepConfig as any
  const req = sc?.request
  const parser = sc?.parser
  if (!engineUrl || typeof engineUrl !== 'string') return null
  if (!req?.url || typeof req.url !== 'string') return null
  if (!parser?.itemFields || typeof parser.itemFields !== 'object' || !parser.itemFields.title) return null
  const nextRaw = parser.nextStep
  const nextHasFields = Boolean(nextRaw?.parser?.itemFields && typeof nextRaw.parser.itemFields === 'object' && nextRaw.parser.itemFields.magnet)
  const rule: TorrentEngineRule = {
    searchPath: req.url,
    method: req.method === 'POST' ? 'POST' : 'GET',
    headers: (req.headers && typeof req.headers === 'object')
      ? Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [String(k).toLowerCase(), String(v)]))
      : undefined,
    payloadType: req.payloadType === 'form' ? 'form' : (req.payloadType === 'json' ? 'json' : undefined),
    payloadTemplate: typeof req.payloadTemplate === 'string' ? req.payloadTemplate : undefined,
    parser: {
      responseType: parser.responseType === 'json' ? 'json' : 'html',
      listPointer: typeof parser.listPointer === 'string' ? parser.listPointer : undefined,
      itemFields: sanitizeItemFields(parser.itemFields),
      nextStep: nextHasFields
        ? {
            request: {
              method: nextRaw.request?.method === 'POST' ? 'POST' : 'GET',
              url: typeof nextRaw.request?.url === 'string' ? nextRaw.request.url : undefined,
              headers: (nextRaw.request?.headers && typeof nextRaw.request.headers === 'object')
                ? Object.fromEntries(Object.entries(nextRaw.request.headers).map(([k, v]) => [String(k).toLowerCase(), String(v)]))
                : undefined,
              payloadType: nextRaw.request?.payloadType === 'form' ? 'form' : (nextRaw.request?.payloadType === 'json' ? 'json' : undefined),
              payloadTemplate: typeof nextRaw.request?.payloadTemplate === 'string' ? nextRaw.request.payloadTemplate : undefined,
            },
            parser: {
              responseType: nextRaw.parser.responseType === 'json' ? 'json' : 'html',
              listPointer: typeof nextRaw.parser.listPointer === 'string' ? nextRaw.parser.listPointer : undefined,
              itemFields: sanitizeItemFields(nextRaw.parser.itemFields),
            },
          }
        : undefined,
    },
  }
  return rule
}

/** itemFields 清洗：只留 src 非空字符串的字段，action/template 字符串化 */
function sanitizeItemFields(raw: unknown): Record<string, TorrentEngineField> {
  const out: Record<string, TorrentEngineField> = {}
  for (const [key, value] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const v = value as Record<string, unknown>
    if (typeof v.src !== 'string' || !v.src.trim()) continue
    out[key] = {
      src: v.src,
      action: typeof v.action === 'string' ? v.action : undefined,
      template: typeof v.template === 'string' ? v.template : undefined,
    }
  }
  return out
}

/** 纸鸢磁力 regulars.json（configName/regulars 数组）→ 可导入 web 源配置数组（无 updatedAt，导入方盖章） */
export function parseRegularsJson(text: string): Array<{
  id: string
  name: string
  baseURL: string
  rule: TorrentEngineRule
  enabled: boolean
}> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  }
  catch {
    throw new TorrentSearchError('规则包不是合法 JSON', 'parse')
  }
  const regulars: unknown[] = Array.isArray(parsed)
    ? parsed
    : (Array.isArray((parsed as any)?.regulars) ? (parsed as any).regulars : [])
  const out: Array<{ id: string, name: string, baseURL: string, rule: TorrentEngineRule, enabled: boolean }> = []
  for (const entry of regulars) {
    const e = entry as any
    if (!e || typeof e !== 'object') continue
    if (e.isExternalEngine === true) continue
    if (!e.engineName || typeof e.engineName !== 'string') continue
    if (!e.engineUrl || typeof e.engineUrl !== 'string') continue
    const rule = normalizeTorrentEngineRule(e.engineUrl, e.stepConfig)
    if (!rule) continue
    const slug = `${e.engineUrl.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '-')}-${e.engineName.replace(/[^a-z0-9\u4e00-\u9fff]+/gi, '-')}`.toLowerCase()
    out.push({
      id: `pm-${slug}`.slice(0, 120),
      name: e.engineName,
      baseURL: e.engineUrl,
      rule,
      enabled: e.engineStatus !== 'disable',
    })
  }
  return out
}
