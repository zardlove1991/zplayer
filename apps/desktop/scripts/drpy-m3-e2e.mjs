// M3 端到端验收：mapper 生成 site.url → 模拟 T4DrpysAdapter 请求拼接 →
// 网关 → 沙箱 → 引擎 → 本地受控站真数据。全链路断言（用后即删式验收脚本）。
import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

let pass = 0
let fail = 0
const check = (name, ok, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${name}`) } else { fail++; console.log(`  ✗ ${name} ${extra}`) }
}

// ── 1. 本地静态站（子进程）──
const serverCode = `
const http = require('node:http')
const LIST_HTML = '<!doctype html><html><body>'
  + '<div class="col"><h2>流浪地球2</h2><div class="me-auto">8.3分</div><a class="card-img" style="background-image:url(/pic/earth2.jpg)" href="/v/1001"></a></div>'
  + '<div class="col"><h2>满江红</h2><div class="me-auto">7.0分</div><a class="card-img" style="background-image:url(/pic/mjh.jpg)" href="/v/1002"></a></div>'
  + '</body></html>'
const s = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (req.url.startsWith('/v/')) { res.end('<h1>影片</h1><div class="play"><a href="/p/1.m3u8">第1集</a></div>'); return }
  res.end(LIST_HTML)
})
s.listen(0, '127.0.0.1', () => console.log('PORT=' + s.address().port))
`
const siteChild = spawn(process.execPath, ['-e', serverCode], { stdio: ['ignore', 'pipe', 'inherit'] })
const siteBase = await new Promise((resolve, reject) => {
  siteChild.stdout.on('data', (d) => {
    const m = String(d).match(/PORT=(\d+)/)
    if (m) resolve(`http://127.0.0.1:${m[1]}`)
  })
  setTimeout(() => reject(new Error('静态站启动超时')), 5000)
})
console.log('[e2e] 静态站:', siteBase)

// ── 2. 受控 drpy 脚本 + TVBox 配置 ──
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drpy-m3-'))
const scriptPath = path.join(workDir, 'local-test.js')
// 一级用最稳生态写法：'js:' 前缀 + 手写 IIFE 语句体（单行字符串——JS 单引号串
// 内不允许裸换行，多行写法 = 脚本 SyntaxError、init 整体失败，已实测踩坑）。
// eval 的是 IIFE 表达式，无全局词法声明（$js.toString 裸语句体在重复 eval 下会
// 撞全局；匿名 function toString 是声明形态 eval 直接 SyntaxError，均已踩坑）。
const yiji = `js:(function(){ var html = request(input); var list = pdfa(html, 'body&&.col'); var d = []; list.forEach(function(it) { d.push({ title: pdfh(it, 'h2&&Text'), desc: pdfh(it, '.me-auto&&Text'), pic_url: pd(it, '.card-img&&style'), url: pd(it, '.card-img&&href') }); }); setResult(d); })()`
fs.writeFileSync(scriptPath, `var rule = {
    title: 'M3验收', host: '${siteBase}', homeUrl: '/', url: '/list.html',
    class_name: '电影&剧集', class_url: '1&2',
    一级: '${yiji.replace(/'/g, "\\'")}',
    二级: '*',
    搜索: '*',
};
`)
const configPath = path.join(workDir, 'config.json')
fs.writeFileSync(configPath, JSON.stringify({
  sites: [
    { key: 'm3drpy', name: 'M3验收源', type: 3, api: './lib/drpy2.min.js', ext: pathToFileURL(scriptPath).href },
    { key: 'm3csp', name: 'Jar源', type: 3, api: 'csp_XXX' },
  ],
}))
const configUrl = pathToFileURL(configPath).href

// ── 3. mapper（真实 parse.ts）：fetch 配置 → 映射 ──
const configText = fs.readFileSync(configPath, 'utf8')
const { parseTvboxConfig, mapSiteToSite } = await import(pathToFileURL(path.join(process.cwd(), 'packages/shared/src/tvbox/parse.ts')))
const parsed = parseTvboxConfig(configText, configUrl)
if (parsed.kind !== 'single') { console.error('配置解析失败'); process.exit(1) }

// ── 4. 网关（真实 drpy-gateway.js）──
const gw = await import(pathToFileURL(path.join(process.cwd(), 'apps/desktop/electron/drpy-gateway.js')))
const { port: gwPort, token: gwToken } = await gw.ensureDrpyGateway({ cacheDir: workDir })
const gatewayUrl = `http://127.0.0.1:${gwPort}/drpy?drpy_token=${gwToken}`
console.log('[e2e] 网关:', gwPort)

// mapper 放开 drpy（网关就绪后映射——与 useTvboxConfig.doSync 相同调用形态）
const mappedSites = []
const skipped = []
for (const raw of parsed.sites) {
  const m = mapSiteToSite(raw, 'm3e2e', configUrl, gatewayUrl)
  if (m.ok) mappedSites.push(m.site)
  else skipped.push(m)
}
check('mapper: drpy 源映射成功', mappedSites.length === 1 && mappedSites[0].type === 't4-drpys', JSON.stringify(skipped))
check('mapper: jar 源仍跳过', skipped.length === 1 && skipped[0].reason.includes('jar'))
const drpySite = mappedSites[0]
check('mapper: url=网关基址（含 token）', drpySite.url === gatewayUrl)
check('mapper: ext=脚本 file:// 地址', String(drpySite.ext).startsWith('file://'))

// ── 5. 模拟 T4DrpysAdapter 请求（URLSearchParams per-param encode，同 FetchHttpClient）──
const adapterGet = (site, params) => {
  const u = new URL(site.url)
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  return new Promise((resolve, reject) => {
    http.get({ host: u.hostname, port: u.port, path: u.pathname + u.search }, (res) => {
      let body = ''
      res.on('data', (c) => { body += c })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    }).on('error', reject)
  })
}

const extend = String(drpySite.ext)
// getCategories：params { extend, filter: true }
{
  const { status, body } = await adapterGet(drpySite, { extend, filter: 'true' })
  const j = JSON.parse(body)
  check('adapter.getCategories: class ≥2', status === 200 && Array.isArray(j.class) && j.class.length >= 2, body.slice(0, 150))
}
// getVideoList：params { ac:'videolist', t, pg, extend }
let firstId = ''
{
  const { status, body } = await adapterGet(drpySite, { ac: 'videolist', t: '1', pg: '1', extend })
  const j = JSON.parse(body)
  const list = j.list || []
  check('adapter.getVideoList: 2 条真数据', status === 200 && list.length === 2, body.slice(0, 150))
  check('adapter.getVideoList: vod_name 正确', list[0]?.vod_name === '流浪地球2' && list[0]?.vod_remarks === '8.3分')
  firstId = String(list[0]?.vod_id ?? '')
}
// getVideoDetail
{
  const { status, body } = await adapterGet(drpySite, { ac: 'detail', ids: firstId, extend })
  const j = JSON.parse(body)
  check('adapter.getVideoDetail: list[0] 存在', status === 200 && !!j?.list?.[0])
}
// search：params { extend, wd, pg }
{
  const { status } = await adapterGet(drpySite, { extend, wd: '流浪', pg: '1' })
  check('adapter.search: HTTP 200', status === 200)
}

siteChild.kill()
gw.stopDrpyGateway()
console.log(`\n[e2e] 结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
