// drpy 壳子（M1 PoC 产物的模块化）：给 drpy2 引擎提供 TVBox quickjs 壳等价的全局注入面。
// 注入面清单（M1 实测锁定，见 docs/superpowers/specs/2026-09-27-drpy-engine-executor-design.md §10）：
//   req(url,obj) / fetch(url,obj)（同步，必须覆盖 Node 异步全局 fetch）
//   pdfh/pdfa/pd（cheerio 实现 && 链规则）/ urljoin / joinUrl
// 其余（log/print/模板/jsp-json 解析/CryptoJS）引擎自带，勿重复注入。
// 依赖库来源 = drpy-webpack dist/drpy-core.min.js（1.63MB 全量核心，零外部依赖，
// 导出真 cheerio + CryptoJS/JSEncrypt/gbkTool；qist 的 cheerio.min.js 是 quickjs
// 向构建，Node 解析失败——M1 实测踩坑）。
'use strict'

const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

/** drpy urljoin 语义：绝对 URL 直返；其余 URL 解析拼接（失败原样返回） */
function urljoin(base, ref) {
  if (!ref) return ''
  if (/^https?:\/\//i.test(ref)) return ref
  try {
    return new URL(ref, base || undefined).toString()
  } catch {
    return ref
  }
}

/** 段内 ':n' 索引（负数从尾数）→ [选择器, 序号] */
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
 * 组装壳子全局并注入 globalThis。异步（需动态 import core bundle 拿 cheerio）。
 * @param {object} opts
 * @param {string} opts.coreDir 含 drpy-core.min.js 的目录（引擎缓存目录）
 * @param {string} [opts.proxy] 形如 http://127.0.0.1:7890；墙外源必需
 * @param {(msg: string) => void} [opts.log] 壳子诊断日志（默认丢弃，避免污染沙箱 stdout）
 */
async function installDrpyShell({ coreDir, proxy = '', log } = {}) {
  const corePath = path.join(coreDir, 'drpy-core.min.js')
  const core = await import(pathToFileURL(corePath))
  const cheerio = core.cheerio
  const emit = typeof log === 'function' ? log : () => {}

  /**
   * pdfh：drpy jsoup 契约——末段永远是提取键（Text/Html/属性名），之前的段是
   * 选择器链。M2 实测踩坑：末段属性名误当选择器 find 会导致 attr 类规则全空
   * （.card-img&&style / a&&href 等）。
   */
  function pdfh(html, parse) {
    if (!html || !parse) return ''
    const $ = cheerio.load(html)
    const segs = parse.split('&&').map(s => s.trim()).filter(Boolean)
    const last = segs.pop() ?? ''
    let $el = $.root()
    for (const segRaw of segs) {
      const [seg, idx] = splitIndex(segRaw)
      const found = applyIndex($el, idx).find(seg)
      if (!found.length) return ''
      $el = found
    }
    if (/^text$/i.test(last)) return ($el.text() || '').trim()
    if (/^html$/i.test(last)) return $el.html() || ''
    const attr = $el.attr(last)
    return attr != null ? attr : ''
  }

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

  function pd(html, parse, baseUrl) {
    return urljoin(baseUrl || '', pdfh(html, parse))
  }

  /** 同步 HTTP（引擎 request() 的传输层）。obj 契约见 drpy2.js request()：
   *  method/headers/data|body/buffer(2=base64)/redirect(0=不跟随)/timeout(秒)。
   *  GET 幂等请求带重试（jsdelivr 偶发 reset，M2 实测）；非 GET 不重试防重复提交。 */
  function req(url, obj = {}) {
    const timeout = obj.timeout ?? 15
    const method = (obj.method || 'GET').toUpperCase()
    const attempts = method === 'GET' ? 3 : 1
    let lastErr = null
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const args = ['-sS', '--compressed', '-m', String(timeout)]
      if (obj.redirect !== 0) args.push('-L')
      if (proxy) args.push('--proxy', proxy)
      for (const [k, v] of Object.entries(obj.headers || {})) args.push('-H', `${k}: ${v}`)
      if (method !== 'GET') args.push('-X', method)
      const body = obj.data ?? obj.body
      if (body != null && method !== 'GET') args.push('--data-binary', String(body))
      args.push('--') // 终结符：URL 来自第三方脚本，防 -o 类参数注入（Mimosa 审计）
      args.push(url)
      try {
        const out = execFileSync('curl', args, {
          maxBuffer: 64 * 1024 * 1024,
          timeout: (timeout + 5) * 1000,
          windowsHide: true,
        })
        if (obj.buffer === 2) return { content: out.toString('base64'), headers: {} }
        return { content: out.toString('utf8'), headers: {} }
      } catch (e) {
        lastErr = e
        if (attempt < attempts) {
          // 同步退避：Node 主线程可用 Atomics.wait 阻塞指定毫秒
          const sleeper = new Int32Array(new SharedArrayBuffer(4))
          Atomics.wait(sleeper, 0, 0, 500 * attempt)
        }
      }
    }
    throw lastErr
  }

  globalThis.req = req
  // 必须覆盖 Node 异步全局 fetch：豆瓣等源脚本 fetch(url, params) 同步取文本，
  // 解析到 Node fetch 会拿到 Promise → 源全空（M1 实测踩坑）
  globalThis.fetch = (url, obj = {}) => req(url, obj).content
  globalThis.pdfh = pdfh
  globalThis.pdfa = pdfa
  globalThis.pd = pd
  globalThis.urljoin = urljoin
  globalThis.joinUrl = urljoin // 引擎 init 内部使用
  emit('[drpy-shell] 已注入: req/fetch/pdfh/pdfa/pd/urljoin' + (proxy ? ` (proxy=${proxy})` : ''))
}

module.exports = { installDrpyShell, urljoin }
