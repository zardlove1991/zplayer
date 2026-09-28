// drpy 引擎 M1 受控实验：本地静态页 + 最小 rule 脚本，确定性验证壳子 pdf 实现出真数据。
// 背景：jsm 生态源普遍站点风控（磁力熊 436 / 豆瓣 frodo 997，实测 2026-09-28），
// 引擎链路（init/home/category/detail）已全通，本实验用活数据证明 pdf 壳子正确。
import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const engineRoot = process.argv[2]
if (!engineRoot) {
  console.error('用法: node scripts/drpy-engine-poc-local.mjs <引擎目录>')
  process.exit(1)
}

// ── 1. 本地静态页：模拟一个影片列表站 ──
// 必须独立子进程：壳子 req 用 execFileSync 阻塞事件循环，若同进程自伺服会死锁
// （curl 等响应 ↔ 服务器等事件循环，实测踩坑——这正是 spec 里引擎放 utilityProcess 的理由）
import { spawn } from 'node:child_process'

const serverCode = `
const http = require('node:http')
const LIST_HTML = \`<!doctype html><html><body>
<div class="col"><h2>流浪地球2</h2><div class="me-auto">8.3分</div><a class="card-img" style="background-image:url(/pic/earth2.jpg)" href="/v/1001"></a></div>
<div class="col"><h2>满江红</h2><div class="me-auto">7.0分</div><a class="card-img" style="background-image:url(/pic/mjh.jpg)" href="/v/1002"></a></div>
<div class="col"><h2>三体</h2><div class="me-auto">9.1分</div><a class="card-img" style="background-image:url(/pic/3body.jpg)" href="/v/1003"></a></div>
</body></html>\`
const DETAIL_HTML = (id) => \`<!doctype html><html><body>
<h1>影片\${id}</h1><div class="play"><a href="/play/\${id}/1.m3u8">第1集</a><a href="/play/\${id}/2.m3u8">第2集</a></div>
</body></html>\`
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (url.pathname.startsWith('/v/')) res.end(DETAIL_HTML(url.pathname.split('/')[2]))
  else res.end(LIST_HTML)
})
server.listen(0, '127.0.0.1', () => console.log('PORT=' + server.address().port))
`
const child = spawn(process.execPath, ['-e', serverCode], { stdio: ['ignore', 'pipe', 'inherit'] })
const port = await new Promise((resolve, reject) => {
  child.stdout.on('data', (d) => {
    const m = String(d).match(/PORT=(\d+)/)
    if (m) resolve(m[1])
  })
  child.on('exit', (code) => reject(new Error('子进程退出 code=' + code)))
  setTimeout(() => reject(new Error('子进程启动超时')), 5000)
})
const BASE = `http://127.0.0.1:${port}`
console.log('[local] 静态站(子进程):', BASE)

// ── 2. 最小 drpy2 rule 脚本（写入引擎可达的临时目录）──
// 形态对齐磁力熊：自定义 category/detail 用 pdfa/pdfh/pd 从页面提取
const script = `
var rule = {
    title: '本地测试',
    host: '${BASE}',
    homeUrl: '/',
    url: '/list.html',
    class_name: '电影&剧集',
    class_url: '1&2',
    一级: $js.toString(() => {
        var html = request(input);
        var list = pdfa(html, 'body&&.col');
        var d = [];
        list.forEach(function(it) {
            d.push({
                title: pdfh(it, 'h2&&Text'),
                desc: pdfh(it, '.me-auto&&Text'),
                pic_url: pd(it, '.card-img&&style'),
                url: pd(it, '.card-img&&href')
            });
        });
        setResult(d);
    }),
    二级: '*',
    搜索: '*',
};
`
const scriptPath = path.join(process.env.TEMP || process.cwd(), 'drpy-local-test.js')
fs.writeFileSync(scriptPath, script)
// 引擎 init 支持 file:// 形态（src/drpy2.js init 的 is_file 分支）
const scriptUrl = pathToFileURL(scriptPath).href

// ── 3. 壳子（与 PoC 相同的注入面）──
const core = await import(pathToFileURL(path.join(engineRoot, 'drpy-core.min.js')))
const cheerio = core.cheerio

function urljoin(base, ref) {
  if (!ref) return ''
  if (/^https?:\/\//i.test(ref)) return ref
  try { return new URL(ref, base || undefined).toString() } catch { return ref }
}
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
  const attr = $el.attr(segs[segs.length - 1])
  return attr != null ? attr : ($el.text() || '').trim()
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
  const out = execFileSync('curl', args, { maxBuffer: 64 * 1024 * 1024, timeout: (timeout + 5) * 1000, windowsHide: true })
  if (obj.buffer === 2) return { content: out.toString('base64'), headers: {} }
  return { content: out.toString('utf8'), headers: {} }
}
globalThis.fetch = (url, obj = {}) => globalThis.req(url, obj).content
globalThis.pdfh = pdfh
globalThis.pdfa = pdfa
globalThis.pd = pd
globalThis.urljoin = urljoin
globalThis.joinUrl = urljoin

// ── 4. 跑引擎 ──
const engine = (await import(pathToFileURL(path.join(engineRoot, process.env.DRPY_ENGINE_FILE || 'drpy2.min.js')))).default
const asJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v)

engine.init(scriptUrl)
const home = asJson(engine.home())
console.log(`[local-poc] home: ${home?.class?.length ?? 0} 分类`)

const list = asJson(engine.category('1', 1, false, ''))
const items = list?.list || []
console.log(`[local-poc] category: ${items.length} 条`)
for (const it of items) console.log('  -', it.vod_name, '|', it.vod_remarks, '|', it.vod_pic, '|', it.vod_id)

if (items.length) {
  const d = asJson(engine.detail(String(items[0].vod_id)))
  const v = d?.list?.[0]
  console.log('[local-poc] detail:', v?.vod_name, '| flags:', v?.vod_play_from, '| play_url:', String(v?.vod_play_url).slice(0, 80))
}
child.kill()
console.log('[local-poc] DONE')
process.exit(0)
