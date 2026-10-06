// 局域网分享服务多类型（video/music/novel/comic）端到端冒烟（plain node，零 Electron 依赖）：
// createShareServer 注入 fetchUpstream / resolveLanAddresses / resolveHostname / requestResolve
// 假件，服务真实监听临时端口，手机侧用真 fetch 打真实 HTTP 往返（风格照 drpy-gateway-test.mjs）。
// 覆盖：四种 kind 的 prepare→页面→列表；/api/resolve 直链快路径与渲染层解析两条路径；
// /api/content 正文（512KB 上限）；/api/pages 漫画图片代理化；token 门禁；上游 host 门禁拒绝；
// m3u8 改写与二进制段透传；生命周期（list/revoke/内容去重/root 302/manifest/icon/健康横幅）。
// 用法：node scripts/share-smoke.mjs（全过退出码 0，任何一项 FAIL 退出码 1）
import { createShareServer } from '../electron/share-server.js'

let pass = 0
let fail = 0
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name} ${extra}`) }
}

// ── 假上游（注入 fetchUpstream；假域名 cdn.example.com 不撞真 DNS）──
const upstreamCalls = []
const M3U8_URL = 'https://cdn.example.com/dir/list.m3u8'
const SEG_URL = 'https://cdn.example.com/dir/seg-2.ts'
const m3u8Body = ['#EXTM3U', '#EXT-X-TARGETDURATION:10', '#EXTINF:9.5,', 'seg-1.ts', '#EXT-X-ENDLIST'].join('\n')
const segBytes = [0x47, 1, 2, 3, 4] // ts 包首字节 0x47，顺带验证不被误嗅探为清单
function fakeFetchUpstream(url, init) {
  upstreamCalls.push({ url, init })
  if (url === M3U8_URL) {
    return Promise.resolve(new Response(m3u8Body, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }))
  }
  if (url === SEG_URL) {
    return Promise.resolve(new Response(new Uint8Array(segBytes), {
      status: 206,
      headers: { 'Content-Type': 'video/mp2t', 'Content-Range': 'bytes 0-4/100', 'Accept-Ranges': 'bytes' },
    }))
  }
  return Promise.resolve(new Response('not found', { status: 404 }))
}

// ── 假渲染层解析桥：resolveScripts 按 `${shareId}:${epIndex}` 预登记解析回传；
//    cmdScripts 按 `${shareId}:${cmd.type}` 预登记命令回执（遥控/进度分支）──
const forwardLog = []
const resolveScripts = new Map()
const cmdScripts = new Map()
function fakeRequestResolve(request) {
  forwardLog.push(request)
  // 命令分支（载荷含 cmd）：按 shareId+type 查回执表
  if (request.cmd) {
    const script = cmdScripts.get(`${request.shareId}:${request.cmd.type}`)
    if (!script) return
    setTimeout(() => server.onResolveResult(request.reqId, script), 20)
    return
  }
  const script = resolveScripts.get(`${request.shareId}:${request.epIndex}`)
  if (!script) return // 永不回传 → 超时分支
  setTimeout(() => server.onResolveResult(request.reqId, script), 20)
}

const server = createShareServer({
  port: 0,
  resolveLanAddresses: () => ['127.0.0.1'],
  resolveHostname: async () => [{ address: '93.184.216.34', family: 4 }], // 假域名 → 公网地址放行
  resolveTimeoutMs: 300, // 超时用例不必等满 12s
  requestResolve: fakeRequestResolve,
  requestCmd: fakeRequestResolve, // 命令与解析共用同一假桥（载荷按 cmd 字段区分）
  fetchUpstream: fakeFetchUpstream,
})
const token = server.token
const BASE = `http://127.0.0.1:${await server.start()}`

console.log('[smoke] 分享服务:', BASE)

const getJson = async (path) => {
  const res = await fetch(BASE + path)
  return { res, data: await res.json().catch(() => ({})) }
}

// ── 1. 启动与 token 门禁 ──
{
  console.log('[smoke] 启动与 token 门禁')
  const health = await fetch(`${BASE}/health?token=${token}`)
  check('服务 /health 200', health.status === 200 && (await health.json()).service === 'zplayer-share')
  const callsBefore = upstreamCalls.length
  const noToken = await fetch(`${BASE}/health`)
  const badToken = await fetch(`${BASE}/health?token=${'f'.repeat(32)}`)
  check('无 token / 错 token 一律 403，上游 fetch 未发起',
    noToken.status === 403 && badToken.status === 403 && upstreamCalls.length === callsBefore)
}

// ── 2. video：prepare → 页面 → 列表 → resolve 两条路径 ──
let videoId = ''
{
  console.log('[smoke] video：prepare → 页面 → 列表 → /api/resolve')
  const r = server.prepare({
    kind: 'video',
    title: '冒烟测试剧',
    sourceName: '冒烟源',
    currentIndex: 1,
    items: [
      { name: '第1集', url: M3U8_URL },
      { name: '第2集', url: 'https://cdn.example.com/dir/movie.mp4' },
      { name: '第3集', url: 'https://cms.example.com/share/4532bc' }, // 播放页形态 → 渲染层解析
      { name: '第4集', url: 'https://cms.example.com/share/never' }, // 永不回传 → 超时
    ],
  })
  videoId = r.id
  check('video prepare → /watch/ 链接', r.ok && r.url === `${BASE}/watch/${videoId}?token=${token}`)

  const page = await fetch(r.url)
  const html = await page.text()
  check('watch 页 200 + 注入 cfg（episodesUrl/resolveUrl/__SHARE__）',
    page.status === 200
    && html.includes('window.__SHARE__')
    && html.includes(`/api/episodes/${videoId}?token=${token}`)
    && html.includes(`/api/resolve?token=${token}&share=${videoId}`))

  const { res: listRes, data: list } = await getJson(`/api/episodes/${videoId}?token=${token}`)
  check('api/episodes 列表只含 index/name（4 项）',
    listRes.status === 200 && list.title === '冒烟测试剧' && list.currentIndex === 1
    && list.episodes.length === 4 && list.episodes[0].index === 0 && list.episodes[0].name === '第1集'
    && list.episodes.every(e => !('url' in e)))

  const direct = await getJson(`/api/resolve?token=${token}&share=${videoId}&ep=0`)
  check('api/resolve 直链快路径（m3u8 → 代理地址 + type=hls，零转发）',
    direct.res.status === 200
    && direct.data.url === `/stream?token=${token}&u=${encodeURIComponent(M3U8_URL)}`
    && direct.data.type === 'hls' && forwardLog.length === 0)
  const mp4 = await getJson(`/api/resolve?token=${token}&share=${videoId}&ep=1`)
  check('api/resolve 直链快路径（mp4 → type=direct）', mp4.data.type === 'direct')

  resolveScripts.set(`${videoId}:2`, { url: 'https://cdn.example.com/dir/resolved.m3u8?sign=xyz' })
  const resolved = await getJson(`/api/resolve?token=${token}&share=${videoId}&ep=2`)
  const fwd = forwardLog.at(-1)
  check('api/resolve 播放页形态 → 转发渲染层，回真实地址代理 + type=hls',
    resolved.res.status === 200
    && resolved.data.url === `/stream?token=${token}&u=${encodeURIComponent('https://cdn.example.com/dir/resolved.m3u8?sign=xyz')}`
    && resolved.data.type === 'hls')
  check('转发契约：payload 恰为 {reqId, shareId, epIndex}，不携带 rawUrl',
    !!fwd && Object.keys(fwd).sort().join(',') === 'epIndex,reqId,shareId'
    && fwd.shareId === videoId && fwd.epIndex === 2 && /^[0-9a-f]{16}$/.test(fwd.reqId))

  const timeout = await getJson(`/api/resolve?token=${token}&share=${videoId}&ep=3`)
  check('api/resolve 渲染层不回传 → 超时 502', timeout.res.status === 502 && String(timeout.data.error).includes('超时'))
}

// ── 3. /stream 代理：m3u8 改写 + 二进制段透传 + host 门禁 ──
{
  console.log('[smoke] /stream：m3u8 改写 / 二进制透传 / host 门禁')
  const res = await fetch(`${BASE}/stream?token=${token}&u=${encodeURIComponent(M3U8_URL)}`)
  const text = await res.text()
  const rewrittenSeg = `/stream?token=${token}&u=${encodeURIComponent('https://cdn.example.com/dir/seg-1.ts')}`
  const call = upstreamCalls.find(c => c.url === M3U8_URL)
  check('m3u8 上游逐行改写回代理（相对段绝对化）+ UA/Referer 注入',
    res.status === 200 && (res.headers.get('content-type') || '').includes('mpegurl')
    && text.includes(rewrittenSeg) && text.includes('#EXT-X-ENDLIST')
    && call.init.headers['User-Agent'].includes('Mozilla/5.0') && call.init.headers.Referer.includes('cdn.example.com'))

  const seg = await fetch(`${BASE}/stream?token=${token}&u=${encodeURIComponent(SEG_URL)}`, { headers: { Range: 'bytes=0-4' } })
  const body = new Uint8Array(await seg.arrayBuffer())
  const segCall = upstreamCalls.find(c => c.url === SEG_URL)
  check('二进制段透传（206 + Range 转发 + Content-Range 回传 + 字节一致，0x47 不误嗅探）',
    seg.status === 206 && seg.headers.get('content-range') === 'bytes 0-4/100'
    && [...body].join(',') === segBytes.join(',') && segCall.init.headers.Range === 'bytes=0-4')

  let gated = true
  for (const bad of ['http://127.0.0.1:29010/x', 'http://192.168.1.1/a.m3u8', 'http://10.0.0.2/a.ts', 'http://localhost/x']) {
    const r = await fetch(`${BASE}/stream?token=${token}&u=${encodeURIComponent(bad)}`)
    if (r.status !== 400 || !(await r.text()).includes('不允许')) { gated = false; break }
  }
  check('上游 host 门禁：环回/私有/localhost 一律 400 拒绝', gated)
}

// ── 4. music：prepare → 页面 → 列表 → resolve（缺地址转发 / .m3u8 快路径）──
{
  console.log('[smoke] music：prepare → 页面 → 列表 → /api/resolve')
  const r = server.prepare({
    kind: 'music',
    title: '冒烟歌单',
    sourceName: '冒烟音源',
    coverUrl: 'https://cdn.example.com/cover.jpg',
    items: [
      { name: '歌曲A' }, // 缺地址 → 点播时渲染层解析
      { name: '歌曲B', url: 'https://cdn.example.com/b.m3u8' },
    ],
  })
  const mid = r.id
  check('music prepare → /music/ 链接', r.ok && r.url === `${BASE}/music/${mid}?token=${token}`)

  const page = await fetch(r.url)
  const html = await page.text()
  check('音乐页 200：audio 元素 + resolveUrl + 封面透传，无 hls.js 依赖',
    page.status === 200
    && html.includes('<audio id="audio"')
    && html.includes(`/api/resolve?token=${token}&share=${mid}`)
    && html.includes('cover.jpg') && !html.includes('hls.min.js'))

  const { res: listRes, data: list } = await getJson(`/api/episodes/${mid}?token=${token}`)
  check('music api/episodes 列表（2 首）', listRes.status === 200 && list.episodes.length === 2 && list.episodes[0].name === '歌曲A')

  resolveScripts.set(`${mid}:0`, { url: 'https://cdn.example.com/song-a.mp3' })
  const mp3 = await getJson(`/api/resolve?token=${token}&share=${mid}&ep=0`)
  check('music 缺地址条目 → 转发渲染层回 mp3 直链（type=direct）',
    mp3.res.status === 200
    && mp3.data.url === `/stream?token=${token}&u=${encodeURIComponent('https://cdn.example.com/song-a.mp3')}`
    && mp3.data.type === 'direct')
  const fast = await getJson(`/api/resolve?token=${token}&share=${mid}&ep=1`)
  check('music 带 .m3u8 地址条目 → 直链快路径（type=hls）', fast.data.type === 'hls' && fast.data.url.includes('/stream?token='))
}

// ── 5. novel：prepare → 页面 → /api/content（正文 / 上限 / 错误）──
{
  console.log('[smoke] novel：prepare → 页面 → /api/content')
  const r = server.prepare({
    kind: 'novel',
    title: '冒烟书',
    sourceName: '冒烟书源',
    items: [
      { name: '第一章', url: 'chapter-id-1' }, // 不透明 chapterId 原样入册
      { name: '第二章', url: 'chapter-id-2' },
      { name: '第三章', url: 'chapter-id-3' },
    ],
  })
  const nid = r.id
  check('novel prepare → /read/ 链接', r.ok && r.url === `${BASE}/read/${nid}?token=${token}`)

  const page = await fetch(r.url)
  const html = await page.text()
  check('小说页 200：contentUrl 注入 + 正文 textContent 分段渲染（innerHTML 只赋静态字面量）',
    page.status === 200
    && html.includes(`/api/content?token=${token}&share=${nid}`)
    && html.includes('p.textContent = lines[i]')
    && [...html.matchAll(/\.innerHTML\s*=\s*(.)/g)].every(m => m[1] === "'"))

  const reject = await getJson(`/api/resolve?token=${token}&share=${nid}&ep=0`)
  check('api/resolve 对 novel 分享 → 400', reject.res.status === 400)

  resolveScripts.set(`${nid}:0`, { content: '第一段\n第二段' })
  const content = await getJson(`/api/content?token=${token}&share=${nid}&ep=0`)
  check('api/content 回传正文（\\n 保留）', content.res.status === 200 && content.data.content === '第一段\n第二段')

  resolveScripts.set(`${nid}:1`, { content: '中'.repeat(400_000) })
  const big = await getJson(`/api/content?token=${token}&share=${nid}&ep=1`)
  const bigText = String(big.data.content || '')
  check('api/content 超 512KB 截断（≤512K 字节、尾字符完整无坏尾）',
    big.res.status === 200
    && Buffer.byteLength(bigText, 'utf8') <= 512 * 1024
    && bigText.endsWith('中') && !bigText.includes('\uFFFD'))

  resolveScripts.set(`${nid}:2`, { error: '桌面端解析失败' })
  const err = await getJson(`/api/content?token=${token}&share=${nid}&ep=2`)
  check('api/content 渲染层 error → 502 透传原因', err.res.status === 502 && err.data.error === '桌面端解析失败')
}

// ── 5.5 comic：prepare → 页面 → /api/pages（图片代理化 / 脏值过滤 / kind 边界）──
{
  console.log('[smoke] comic：prepare → 页面 → /api/pages')
  const r = server.prepare({
    kind: 'comic',
    title: '冒烟漫画',
    sourceName: '冒烟漫画源',
    items: [
      { name: '第1话', url: 'chapter-uuid-1' },
      { name: '第2话', url: 'chapter-uuid-2' },
    ],
  })
  const cid = r.id
  check('comic prepare → /comic/ 链接', r.ok && r.url === `${BASE}/comic/${cid}?token=${token}`)

  const page = await fetch(r.url)
  const html = await page.text()
  check('漫画页 200：pagesUrl 注入 + 图片流 lazy 渲染（innerHTML 只赋静态字面量）',
    page.status === 200
    && html.includes(`/api/pages?token=${token}&share=${cid}`)
    && html.includes("img.loading = 'lazy'")
    && [...html.matchAll(/\.innerHTML\s*=\s*(.)/g)].every(m => m[1] === "'"))

  const reject = await getJson(`/api/resolve?token=${token}&share=${cid}&ep=0`)
  check('api/resolve 对 comic 分享 → 400', reject.res.status === 400)

  resolveScripts.set(`${cid}:0`, { pages: ['https://img.example.com/p1.jpg', 'https://img.example.com/p2.jpg', 'http://127.0.0.1:29010/evil.jpg'] })
  const pages = await getJson(`/api/pages?token=${token}&share=${cid}&ep=0`)
  check('api/pages 回代理图片数组（内网图片被滤掉）',
    pages.res.status === 200
    && pages.data.pages.length === 2
    && pages.data.pages[0] === `/stream?token=${token}&u=${encodeURIComponent('https://img.example.com/p1.jpg')}`)

  resolveScripts.set(`${cid}:1`, { error: '桌面端解析失败' })
  const err = await getJson(`/api/pages?token=${token}&share=${cid}&ep=1`)
  check('api/pages 渲染层 error → 502 透传原因', err.res.status === 502 && err.data.error === '桌面端解析失败')
}

// ── 5.8 生命周期：list/revoke/去重/root 跳转/manifest/icon/健康检测 ──
{
  console.log('[smoke] 生命周期：list/revoke/去重/root/manifest/health')
  const a = server.prepare({ kind: 'video', title: '生命周期A', currentIndex: 0, items: [{ name: '第1集', url: 'https://cdn.example.com/dir/1.m3u8' }] })
  check('生命周期 prepare ok', a.ok)

  const listed = await (await getJson(`/api/shares?token=${token}`)).data
  check('api/shares 列表含新分享（title/kind/createdAt 齐全）',
    listed.shares.some(s => s.id === a.id && s.kind === 'video' && s.title === '生命周期A' && s.createdAt > 0))

  // 内容去重：同内容（换初始集）复用 shareId，不新增条目
  const a2 = server.prepare({ kind: 'video', title: '生命周期A', currentIndex: 0, items: [{ name: '第1集', url: 'https://cdn.example.com/dir/1.m3u8' }] })
  const afterDedup = await (await getJson(`/api/shares?token=${token}`)).data
  check('同内容 prepare 去重（复用 shareId）', a2.ok && a2.id === a.id && afterDedup.shares.filter(s => s.title === '生命周期A').length === 1)

  // root：有分享 302 到最新一条
  const root = await fetch(`${BASE}/?token=${token}`, { redirect: 'manual' })
  const latest = (await (await getJson(`/api/shares?token=${token}`)).data).shares.slice(-1)[0]
  check('root 302 → 最新分享', root.status === 302 && root.headers.get('location') === latest.url)

  // manifest + icon
  const manifest = await (await getJson(`/manifest.webmanifest?token=${token}`)).data
  check('manifest 字段齐全（standalone/start_url/icon）',
    manifest.start_url === `/?token=${token}` && manifest.display === 'standalone' && manifest.icons[0].src.includes('/icon.svg'))
  const icon = await fetch(`${BASE}/icon.svg?token=${token}`)
  check('icon.svg 200', icon.status === 200 && (await icon.text()).includes('<svg'))

  // 健康检测端点
  const health = await (await getJson(`/health?token=${token}`)).data
  check('health 端点（横幅轮询用）', health.ok === true)

  // 页面带离线横幅 + 检测脚本 + manifest 链接
  const pageHtml = await (await fetch(a.url)).text()
  check('页面含离线横幅/检测脚本/manifest 链接',
    pageHtml.includes('id="offline-banner"') && pageHtml.includes('checkHealth') && pageHtml.includes('rel="manifest"'))

  // revoke：列表消失 + 扫码 404 + 再 revoke ok:false
  const revoked = await (await getJson(`/api/shares/revoke?token=${token}&id=${a.id}`)).data
  const afterRevoke = await (await getJson(`/api/shares?token=${token}`)).data
  const dead = await fetch(a.url)
  const revokeAgain = await (await getJson(`/api/shares/revoke?token=${token}&id=${a.id}`)).data
  check('revoke 失效（列表消失/扫码 404/重复 revoke ok:false）',
    revoked.ok === true && !afterRevoke.shares.some(s => s.id === a.id) && dead.status === 404 && revokeAgain.ok === false)
}

// ── 5.9 遥控命令桥：/remote 页 + /api/remote（state/seek/换集/进度/投屏）──
{
  console.log('[smoke] 遥控命令桥')
  const v = server.prepare({ kind: 'video', title: '遥控冒烟', currentIndex: 0, items: [{ name: '第1集', url: M3U8_URL }, { name: '第2集', url: M3U8_URL }] })
  const vid = v.id
  const page = await fetch(`${BASE}/remote/${vid}?token=${token}`)
  const pageHtml = await page.text()
  check('remote 页 200：cmdUrl 注入 + 传输/音量/投屏控件',
    page.status === 200
    && pageHtml.includes(`/api/remote?token=${token}&share=${vid}`)
    && pageHtml.includes('cast-btn') && pageHtml.includes('volume'))

  resolveScripts.set(`${vid}:state`, { state: { playing: true, currentTime: 30, duration: 600, volume: 0.7, episodeIndex: 0, episodeCount: 2, episodeName: '第1集' } })
  cmdScripts.set(`${vid}:state`, { state: { playing: true, currentTime: 30, duration: 600, volume: 0.7, episodeIndex: 0, episodeCount: 2, episodeName: '第1集' } })
  const stateCmd = await getJson(`/api/remote?token=${token}&share=${vid}&cmd=${encodeURIComponent(JSON.stringify({ type: 'state' }))}`)
  check('state 命令回执状态快照', stateCmd.res.status === 200 && stateCmd.data.state?.playing === true && stateCmd.data.state?.duration === 600)

  cmdScripts.set(`${vid}:seek`, { state: { playing: true, currentTime: 120, duration: 600 } })
  const seekCmd = await getJson(`/api/remote?token=${token}&share=${vid}&cmd=${encodeURIComponent(JSON.stringify({ type: 'seek', value: 120 }))}`)
  check('seek 命令回执', seekCmd.res.status === 200 && seekCmd.data.state != null)

  const progCmd = await getJson(`/api/remote?token=${token}&share=${vid}&cmd=${encodeURIComponent(JSON.stringify({ type: 'progress', ep: 1, t: 45, dur: 600 }))}`)
  check('progress 命令（fire-and-forget 回执被丢）', progCmd.res.status === 200 && forwardLog.some(f => f.cmd?.type === 'progress'))

  const musicShare = server.prepare({ kind: 'music', title: '非视频', items: [{ name: '歌' }] })
  const reject = await getJson(`/api/remote?token=${token}&share=${musicShare.id}&cmd=${encodeURIComponent(JSON.stringify({ type: 'state' }))}`)
  check('非 video 分享 → 400', reject.res.status === 400)
}

// ── 6. 跨 kind 边界与未知分享 ──
{
  console.log('[smoke] 跨 kind 边界')
  const cross = await getJson(`/api/content?token=${token}&share=${videoId}&ep=0`)
  check('api/content 对 video 分享 → 400', cross.res.status === 400)
  const miss = await getJson(`/api/resolve?token=${token}&share=00000000&ep=0`)
  check('api/resolve 未知分享 → 404', miss.res.status === 404)
  const expired = await fetch(`${BASE}/watch/00000000?token=${token}`)
  check('未知分享页 → 404 过期页', expired.status === 404 && (await expired.text()).includes('分享不存在'))
}

server.stop()
console.log(`\n[smoke] 结果: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
