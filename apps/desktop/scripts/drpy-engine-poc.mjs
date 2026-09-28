// drpy 引擎 M1 PoC：plain Node 宿主 drpy2 引擎，验证 init/home/category/detail 链路。
// 调研结论（2026-09-28，src/drpy2.js 逐行核对 + 迭代实测）：
//   - 壳子注入面 = 全局 req(url,obj)→{content,headers}（同步）+ pdfh/pdfa/pd（HTML 规则解析，
//     引擎 defaultParser 引用外部全局，TVBox 由 quickjs 壳提供）。脚本经 init() eval 进引擎
//     作用域，jsp.pdfh → pdfh2 → defaultParser.pdfh → 壳子全局，链路已逐行核对。
//   - 引擎缓存 = 部署版配对（qist lib：drpy2.min.js + drpy-core-lite.min.js 同目录）。
//     src/ 源码版需 webpack 构建，不能直接 import（实测踩坑）。
//   - 壳子依赖库来源 = drpy-webpack dist/drpy-core.min.js（1.63MB 全量 core：导出真
//     cheerio + CryptoJS/JSEncrypt/gbkTool，零外部依赖，Node 可解析；qist 的
//     cheerio.min.js 是 quickjs 向构建，Node 解析失败——已实测踩坑）。
// 用法：node scripts/drpy-engine-poc.mjs <引擎目录（含 drpy2.min.js）> [脚本URL]
//       DRPY_ENGINE_FILE=drpy3/drpy3.js 可切换实验引擎
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const engineRoot = process.argv[2]
if (!engineRoot) {
  console.error('用法: node scripts/drpy-engine-poc.mjs <引擎目录（含 drpy2.min.js）> [脚本URL]')
  process.exit(1)
}
const scriptUrl = process.argv[3] || 'https://cdn.jsdelivr.net/gh/qist/tvbox@master/js/cilixiong.js'

// ─── 壳子：依赖库（drpy-core 全量 bundle 提供真 cheerio）───
const core = await import(pathToFileURL(path.join(engineRoot, 'drpy-core.min.js')))
const cheerio = core.cheerio

/** drpy urljoin 语义：绝对 URL 直返；// 协议相对；/ 根相对；../ 上跳 */
function urljoin(base, ref) {
  if (!ref) return ''
  if (/^https?:\/\//i.test(ref)) return ref
  try {
    return new URL(ref, base || undefined).toString()
  } catch {
    return ref
  }
}

/** 段内 ':n' 索引（负数从尾数）→ 从选择器剥离并应用 */
function splitIndex(seg) {
  const m = seg.match(/:(-?\d+)$/)
  if (!m) return [seg, null]
  return [seg.slice(0, m.index), parseInt(m[1], 10)]
}

function applyIndex($el, idx) {
  if (idx == null) return $el
  const i = idx < 0 ? $el.length + idx : idx
  return $el.eq(i)
}

/**
 * pdfh：'&&' 链式下钻，末段为提取键（Text/Html/text/html）或属性名。
 * 对齐磁力熊等源的实际用法；style 属性里的 url(...) 包装由引擎 pdfh2 处理。
 */
function pdfh(html, parse) {
  if (!html || !parse) return ''
  const $ = cheerio.load(html)
  const segs = parse.split('&&').map(s => s.trim()).filter(Boolean)
  let $el = $.root()
  for (let i = 0; i < segs.length; i++) {
    const [seg, idx] = splitIndex(segs[i])
    if (i === segs.length - 1 && /^(text|html)$/i.test(seg)) {
      const target = applyIndex($el, idx)
      if (!target.length) return ''
      return /^html$/i.test(seg) ? (target.html() || '') : (target.text() || '').trim()
    }
    const found = applyIndex($el, idx).find(seg)
    if (!found.length) return ''
    $el = found
  }
  // 末段是属性名
  const attr = $el.attr(segs[segs.length - 1])
  return attr != null ? attr : ($el.text() || '').trim()
}

/** pdfa：'&&' 链式选择，返回匹配元素 outerHTML 字符串数组 */
function pdfa(html, parse) {
  if (!html || !parse) return []
  const $ = cheerio.load(html)
  const segs = parse.split('&&').map(s => s.trim()).filter(Boolean)
  let $el = $.root()
  for (const segRaw of segs) {
    const [seg, idx] = splitIndex(segRaw)
    const found = applyIndex($el, idx).find(seg)
    if (!found.length) return []
    $el = found
  }
  return $el.toArray().map(el => $.html(el))
}

/** pd：pdfh + urljoin */
function pd(html, parse, baseUrl) {
  return urljoin(baseUrl || '', pdfh(html, parse))
}

// ─── 壳子：同步 HTTP（引擎 request() 的传输层）───
// 代理：读 https_proxy/HTTPS_PROXY 环境变量（桌面正式集成时由 Electron 传入系统代理，
// 与 pan-service/TMDB 探测同语义；墙外源如磁力熊必需）
const PROXY = process.env.https_proxy || process.env.HTTPS_PROXY || ''
globalThis.req = (url, obj = {}) => {
  const timeout = obj.timeout ?? 15
  const args = ['-sS', '--compressed', '-m', String(timeout)]
  if (obj.redirect !== 0) args.push('-L')
  if (PROXY) args.push('--proxy', PROXY)
  for (const [k, v] of Object.entries(obj.headers || {})) args.push('-H', `${k}: ${v}`)
  const method = (obj.method || 'GET').toUpperCase()
  if (method !== 'GET') args.push('-X', method)
  const body = obj.data ?? obj.body
  if (body != null && method !== 'GET') args.push('--data-binary', String(body))
  args.push(url)
  const out = execFileSync('curl', args, {
    maxBuffer: 64 * 1024 * 1024,
    timeout: (timeout + 5) * 1000,
    windowsHide: true,
  })
  if (obj.buffer === 2) return { content: out.toString('base64'), headers: {} }
  return { content: out.toString('utf8'), headers: {} }
}

// ─── 注入 pdf 壳子（引擎 defaultParser 引用的外部全局）───
globalThis.pdfh = pdfh
globalThis.pdfa = pdfa
globalThis.pd = pd
globalThis.urljoin = urljoin
globalThis.joinUrl = urljoin // init 内部使用（joinUrl is not defined 实测踩坑）

// ─── 壳子：fetch（脚本直调的同步抓取，与 request 同义）───
// 必须覆盖 Node 的异步全局 fetch：豆瓣等源脚本用 fetch(url, params) 同步取文本，
// 若解析到 Node fetch 会拿到 Promise → JSON.parse(Promise) 抛错 → 源全空（实测踩坑）
globalThis.fetch = (url, obj = {}) => globalThis.req(url, obj).content

const engineFile = process.env.DRPY_ENGINE_FILE || 'drpy2.min.js'
const engine = (await import(pathToFileURL(path.join(engineRoot, engineFile)))).default

// drpy2 的 home/category/detail/search 返回 JSON **字符串**（源码注释 @returns {string}）
const asJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v)

console.log('[poc] init:', scriptUrl)
engine.init(scriptUrl)

const home = asJson(engine.home())
const classes = home?.class || []
console.log(`[poc] home: ${classes.length} 个分类`, classes.slice(0, 5).map(c => `${c.type_id}:${c.type_name}`).join(' | '))

if (classes.length) {
  const tid = process.env.DRPY_TID || String(classes[0].type_id)
  const list = asJson(engine.category(tid, 1, false, ''))
  console.log(`[poc] category(${tid}): ${list?.list?.length ?? 0} 条, pagecount=${list?.pagecount}`)
  console.log('[poc] first:', JSON.stringify(list?.list?.[0]).slice(0, 300))
  const firstId = list?.list?.[0]?.vod_id
  if (firstId != null) {
    const detail = asJson(engine.detail(String(firstId)))
    const v = detail?.list?.[0]
    console.log('[poc] detail:', v?.vod_name, '| flags:', v?.vod_play_from, '| play_url 前 120:', String(v?.vod_play_url).slice(0, 120))
  }
}
console.log('[poc] DONE')
