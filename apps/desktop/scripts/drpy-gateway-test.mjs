// drpy 网关 M2 验收测试（plain node，无 Electron 依赖）：
//   1. /health 可用
//   2. file:// 受控源 → home/category/detail 全链路出真数据（mac-JSON 形态断言）
//   3. 真实源（jsdelivr 豆瓣）→ 结构化 mac-JSON（站点风控下占位也算通过）
//   4. 搜索与播放端点形态
// 用法：node scripts/drpy-gateway-test.mjs
import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'

const root = process.argv[2] || 'C:/Users/Administrator/AppData/Local/Temp/drpy-engine'
let pass = 0
let fail = 0
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log(`  ✓ ${name}`) } else { fail++; console.log(`  ✗ ${name} ${extra}`) }
}

// ── 本地静态站（子进程，防同进程死锁——M1 教训）──
const serverCode = `
const http = require('node:http')
const LIST_HTML = \`<!doctype html><html><body>
<div class="col"><h2>流浪地球2</h2><div class="me-auto">8.3分</div><a class="card-img" style="background-image:url(/pic/earth2.jpg)" href="/v/1001"></a></div>
<div class="col"><h2>满江红</h2><div class="me-auto">7.0分</div><a class="card-img" style="background-image:url(/pic/mjh.jpg)" href="/v/1002"></a></div>
<div class="col"><h2>三体</h2><div class="me-auto">9.1分</div><a class="card-img" style="background-image:url(/pic/3body.jpg)" href="/v/1003"></a></div>
</body></html>\`
const DETAIL_HTML = (id) => \`<!doctype html><html><body>
<h1>影片\${id}</h1><div class="play"><a href="/play/\${id}/1.m3u8">第1集</a></div>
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
  setTimeout(() => reject(new Error('静态站启动超时')), 5000)
})
const BASE = `http://127.0.0.1:${port}`
console.log('[test] 静态站:', BASE)

// ── 受控源脚本 ──
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drpy-gw-test-'))
const scriptPath = path.join(cacheDir, 'local-test.js')
fs.writeFileSync(scriptPath, `var rule = {
    title: '本地测试', host: '${BASE}', homeUrl: '/', url: '/list.html',
    class_name: '电影&剧集', class_url: '1&2',
    一级: $js.toString(() => {
        var html = request(input);
        var list = pdfa(html, 'body&&.col');
        var d = [];
        list.forEach(function(it) {
            d.push({ title: pdfh(it, 'h2&&Text'), desc: pdfh(it, '.me-auto&&Text'), pic_url: pd(it, '.card-img&&style'), url: pd(it, '.card-img&&href') });
        });
        setResult(d);
    }),
    二级: '*',
    搜索: '*',
};
`)
const scriptUrl = pathToFileURL(scriptPath).href

// ── 启动网关 ──
const gw = await import(pathToFileURL(path.join(process.cwd(), 'apps/desktop/electron/drpy-gateway.js')))
const { port: gwPort, token: gwToken, adopted } = await gw.ensureDrpyGateway({ cacheDir })
console.log('[test] 网关:', gwPort, '| adopted:', adopted)
check('网关: 非收养（token 语义下收养失效）', adopted === false)
check('网关: token 非空（≥32 hex）', typeof gwToken === 'string' && gwToken.length >= 32)

const get = (q) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: gwPort, path: q }, (res) => {
    let body = ''
    res.on('data', (c) => { body += c })
    res.on('end', () => resolve({ status: res.statusCode, body }))
  }).on('error', reject)
})
const T = `drpy_token=${gwToken}`

// 0. 鉴权：无 token / 错 token 一律 403（审查 Important 4 的 drive-by 形状封堵）
{
  const noToken = await get(`/drpy?extend=${encodeURIComponent(scriptUrl)}&filter=true`)
  check('鉴权: 无 token 403', noToken.status === 403, `status=${noToken.status}`)
  const badToken = await get(`/drpy?drpy_token=${'0'.repeat(gwToken.length)}&extend=x`)
  check('鉴权: 错 token 403', badToken.status === 403, `status=${badToken.status}`)
  const health = await get('/health')
  check('health: 无需 token（存活探测用）', health.status === 200)
}

// 1. health
{
  const { status, body } = await get('/health')
  const j = JSON.parse(body)
  check('health 可用', status === 200 && j.ok && j.ver === 'drpy-gateway-1')
}

// 2. 受控源 home（mac-JSON class）
{
  const { status, body } = await get(`/drpy?${T}&extend=${encodeURIComponent(scriptUrl)}&filter=true`)
  const j = JSON.parse(body)
  check('home: HTTP 200', status === 200, `status=${status} body=${body.slice(0, 200)}`)
  check('home: class 数组 ≥2', Array.isArray(j.class) && j.class.length >= 2, JSON.stringify(j).slice(0, 200))
  check('home: mac-JSON 信封 code=1', j.code === 1)
}

// 3. 受控源 category（真数据）
{
  const { status, body } = await get(`/drpy?${T}&extend=${encodeURIComponent(scriptUrl)}&ac=videolist&t=1&pg=1`)
  const j = JSON.parse(body)
  const list = j.list || []
  if (process.env.DRGW_DEBUG) console.log('  [debug] category[0]:', JSON.stringify(list[0]))
  check('category: 3 条真数据', status === 200 && list.length === 3, JSON.stringify(j).slice(0, 200))
  check('category: 首条 vod_name=流浪地球2', list[0]?.vod_name === '流浪地球2')
  check('category: desc/pic 解析正确', list[0]?.vod_remarks === '8.3分' && String(list[0]?.vod_pic).includes('earth2.jpg'))
  // 4. detail
  const id = list[0]?.vod_id
  const d = JSON.parse((await get(`/drpy?${T}&extend=${encodeURIComponent(scriptUrl)}&ac=detail&ids=${id}`)).body)
  check('detail: vod_play_from/url 存在', !!d?.list?.[0]?.vod_play_from && !!d?.list?.[0]?.vod_play_url)
}

// 5. 搜索形态（通配模板 → 引擎占位也算形态正确）
  // 通配 搜索:'*' 脚本引擎返回占位（无 list 字段）属正常生态行为，adapter parseList 对
  // 缺 list 完全兼容（返回 0 条）——断言只要求 HTTP 200 + 合法 JSON
  {
    const { status, body } = await get(`/drpy?${T}&extend=${encodeURIComponent(scriptUrl)}&wd=${encodeURIComponent('流浪')}&pg=1`)
    const j = JSON.parse(body)
    check('search: HTTP 200 + JSON 合法', status === 200 && typeof j === 'object', JSON.stringify(j).slice(0, 150))
  }

// 6. 真实源（豆瓣，直连可达；frodo 风控下结构化占位也算通过）
{
  const { status, body } = await get(`/drpy?${T}&extend=${encodeURIComponent('https://cdn.jsdelivr.net/gh/qist/tvbox@master/js/drpy.js')}&filter=true`)
  const j = JSON.parse(body)
  check('真实源(豆瓣): home mac-JSON', status === 200 && Array.isArray(j.class) && j.class.length > 0, JSON.stringify(j).slice(0, 150))
}

child.kill()
// 关闭网关：不留孤儿实例（孤儿会占端口窗口 + 其 cacheDir 指向已删的 mkdtemp
// 目录，干扰下一次测试——审查 G）
gw.stopDrpyGateway()
console.log(`\n[test] 结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
