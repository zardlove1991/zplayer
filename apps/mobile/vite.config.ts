import type { Plugin } from 'vite'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { Readable } from 'node:stream'
import tls from 'node:tls'
import Uni from '@dcloudio/vite-plugin-uni'
import UniHelperComponents from '@uni-helper/vite-plugin-uni-components'
import { WotResolver } from '@uni-helper/vite-plugin-uni-components/resolvers'
import UniHelperLayouts from '@uni-helper/vite-plugin-uni-layouts'
import UniHelperManifest from '@uni-helper/vite-plugin-uni-manifest'
import UniHelperPages from '@uni-helper/vite-plugin-uni-pages'
import AutoImport from 'unplugin-auto-import/vite'
import { defineConfig, loadEnv  } from 'vite'

import { defaultRewriteUri, stripM3u8Ads } from '../../packages/m3u8-strip/src'
import { EDGE_FORGED_HEADERS } from '../../packages/shared/src/novel/tts/edge-transport'

/**
 * m3u8 文本改写 (H5 dev 兜底): 调用 packages/m3u8-strip 的 stripM3u8Ads 做广告过滤 + URI 重写。
 *
 * 这里用相对路径源码 import 而非 '@zplayer/m3u8-strip' 包: vite 加载 vite.config.ts 时 esbuild externalize-deps
 * 外部化 bare specifier, mobile 无 type:module → CJS config bundle → require ESM-only 包失败 (Task 3 Gap 8)。
 * 相对路径 import 不外部化, stripM3u8Ads 直接打进 config bundle。应用代码 (ad-filter.ts) 走 vite serve 用包。
 * 算法真相源在 packages/m3u8-strip/src/index.ts (时长模式匹配 + query merge), 这里只传
 * vite proxy 特有的 rewriteUri (包 /__proxy/)。APP/H5 build 走 ploader-string.ts (pLoader),
 * 三者算法一致, 由 scripts/verify-ploader-parity.mjs 防漂移。
 */
function rewriteM3U8Text(text: string, baseUrl: string, hostname: string): string {
  const rewriteUri = (line: string) => defaultRewriteUri(line, baseUrl, (u) => `/__proxy/${encodeURIComponent(u)}`)
  return stripM3u8Ads(text, { baseUrl, hostname, rewriteUri, logTag: 'vite proxy ad-strip' })
}

// 上游代理（Clash 等）：H5 dev 的 /__proxy/ 用 Node fetch 转发上游请求，Node fetch 不跟随 Windows
// 系统代理，被墙上游（GitHub raw、TMDB 等）直连必挂 → 502；desktop 端 Electron 跟随系统代理所以正常。
// 因此探测本机本地代理（常见端口 + 环境变量 + Windows 注册表，端口表与 desktop main.js 保持一致），
// 探测到后所有公网 http(s) 上游统一走代理（与 desktop 行为对齐）；localhost/私网目标仍直连
// （LAN IPTV 源 192.168.x.x、本地 LLM localhost:11434 不能进隧道）。探测用 CONNECT 握手验证端口可用。
const UPSTREAM_PROXY_PORTS = [7890, 7897, 10809, 2080, 33210, 20171, 8889]
interface UpstreamProxyCandidate {
  host: string
  port: number
}

// 收集上游代理候选：固定常见端口 + 环境变量 + Windows 系统代理（与 desktop main.js 同逻辑）。
function upstreamProxyCandidates(): UpstreamProxyCandidate[] {
  const list: UpstreamProxyCandidate[] = UPSTREAM_PROXY_PORTS.map((port) => ({ host: '127.0.0.1', port }))
  const seen = new Set(list.map((c) => `${c.host}:${c.port}`))
  const push = (host: string, port: number) => {
    if (!host || !Number.isInteger(port) || port <= 0 || port > 65535)
      return
    const key = `${host}:${port}`
    if (!seen.has(key)) {
      seen.add(key)
      list.push({ host, port })
    }
  }
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    const v = (process.env[k] || '').trim()
    if (!v)
      continue
    try {
      const u = /^[a-z]+:\/\//i.test(v) ? new URL(v) : new URL(`http://${v}`)
      if (u.protocol === 'http:' || u.protocol === 'https:')
        push(u.hostname, Number(u.port) || 80)
    }
    catch { /* 忽略无效代理地址 */ }
  }
  if (process.platform === 'win32') {
    try {
      const base = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
      const en = execFileSync('reg', ['query', base, '/v', 'ProxyEnable'], { encoding: 'utf8', timeout: 2000 })
      if (/0x1/i.test(en)) {
        const sv = execFileSync('reg', ['query', base, '/v', 'ProxyServer'], { encoding: 'utf8', timeout: 2000 })
        const m = sv.match(/ProxyServer\s+REG_SZ\s+(\S+)/i)
        if (m) {
          for (const part of m[1].split(';')) {
            if (!part || part.includes('='))
              continue
            const idx = part.lastIndexOf(':')
            if (idx > 0)
              push(part.slice(0, idx), Number(part.slice(idx + 1)))
            else
              push(part, 80)
          }
        }
      }
    }
    catch { /* reg 不可用时静默 */ }
  }
  return list
}
const UPSTREAM_PROXY_TTL_MS = 60000
// 全扫描未命中后 30s 内不再空扫：此前探测失败不缓存，代理没开时每个公网请求都要先扫
// 7 个端口（最坏 ~10s）再直连挂起——TMDB 等被墙上游的链路被无谓拖死
const UPSTREAM_PROXY_MISS_TTL_MS = 30000
let upstreamProxyCfg: { host: string; port: number; at: number } | null = null
let upstreamProxyMissAt = 0
let upstreamProxyProbePromise: Promise<{ host: string; port: number } | null> | null = null
// ProxyAgent 随 cfg 缓存复用连接池：此前每个请求都 new ProxyAgent，TLS 会话无法复用，放大慢链路抖动
let upstreamProxyAgent: { host: string; port: number, agent: any } | null = null

// localhost/私网/保留地址不走隧道：LAN IPTV 源（192.168.x.x）、本地 LLM（localhost:11434）必须直连
function isDirectBypassHost(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase()
    // 单标签主机名 / IPv6 字面量（含冒号）按内网处理，直连
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.includes(':') || !h.includes('.'))
      return true
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h))
      return true
    const m = h.match(/^172\.(\d+)\./)
    return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31
  }
  catch {
    return false
  }
}

function probeUpstreamProxy(): Promise<{ host: string; port: number } | null> {
  if (upstreamProxyCfg && Date.now() - upstreamProxyCfg.at < UPSTREAM_PROXY_TTL_MS)
    return Promise.resolve(upstreamProxyCfg)
  if (upstreamProxyMissAt && Date.now() - upstreamProxyMissAt < UPSTREAM_PROXY_MISS_TTL_MS)
    return Promise.resolve(null)
  if (upstreamProxyProbePromise)
    return upstreamProxyProbePromise
  upstreamProxyProbePromise = (async () => {
    // TTL 到期复探先清旧结果：此前复探失败仍返回旧配置，代理关掉后所有公网上游 502 到重启 dev server
    const prev = upstreamProxyCfg
    upstreamProxyCfg = null
    const candidates = upstreamProxyCandidates()
    // 复探时把上次命中的候选提到最前，正常情况第一次 CONNECT 就续期成功
    if (prev) {
      const idx = candidates.findIndex(c => c.host === prev.host && c.port === prev.port)
      if (idx > 0)
        candidates.unshift(...candidates.splice(idx, 1))
    }
    for (const cand of candidates) {
      const ok = await new Promise<boolean>((resolve) => {
        const sock = connect({ host: cand.host, port: cand.port, timeout: 1500 })
        let settled = false
        const done = (v: boolean) => {
          if (!settled) {
            settled = true
            sock.destroy()
            resolve(v)
          }
        }
        sock.once('connect', () => {
          // 探测目标用 gstatic：全球可达的隧道健康探针，只验证「这条代理隧道通」，不绑定某个具体上游
          sock.write('CONNECT www.gstatic.com:443 HTTP/1.1\r\nHost: www.gstatic.com:443\r\n\r\n')
        })
        sock.once('data', (buf) => done(/^HTTP\/1\.[01] 200/i.test(buf.toString('latin1'))))
        sock.once('error', () => done(false))
        sock.once('timeout', () => done(false))
        sock.once('close', () => done(false))
      })
      if (ok) {
        upstreamProxyCfg = { host: cand.host, port: cand.port, at: Date.now() }
        break
      }
    }
    if (!upstreamProxyCfg)
      upstreamProxyMissAt = Date.now()
    return upstreamProxyCfg
  })().finally(() => { upstreamProxyProbePromise = null })
  return upstreamProxyProbePromise
}

// undici 动态 import：config bundle 为 CJS，静态 import ESM-only 包会失败（见文件头注释）
async function upstreamProxyDispatcher(): Promise<any> {
  const cfg = await probeUpstreamProxy()
  if (!cfg)
    return undefined
  if (!upstreamProxyAgent || upstreamProxyAgent.host !== cfg.host || upstreamProxyAgent.port !== cfg.port) {
    try {
      const { ProxyAgent } = await import('undici')
      upstreamProxyAgent = { host: cfg.host, port: cfg.port, agent: new ProxyAgent(`http://${cfg.host}:${cfg.port}`) }
    }
    catch {
      return undefined
    }
  }
  return upstreamProxyAgent.agent
}

function corsProxyPlugin(): Plugin {
  return {
    name: 'cors-proxy',
    configureServer(server) {
      // ⚠️ 威胁模型(2026-09 审计 6.3)：/__proxy/ 是 dev-only 的**无鉴权开放代理**，
      // 且回 ACAO:* —— dev 期间同浏览器里打开的任意网页都可借它转发任意 http(s)
      // 请求（含内网 LAN IPTV，这是有意支持的能力）。仅存在于 vite dev server，
      // 不进生产产物；生产环境的等价能力由各端原生 http 层承担。
      // /__ws-proxy/：Edge TTS (speech.platform.bing.com) 现校验 Origin/UA，浏览器直连
      // wss 必 403（2026-09 实测：extension Origin + Edg UA 才放行）。dev 下由 vite 以
      // 伪造头代为完成 WS 握手，之后纯字节管道转发（H5 prod 无 dev server，听书不可用）
      server.httpServer?.on('upgrade', (req, clientSocket, head) => {
        if (!req.url?.startsWith('/__ws-proxy/')) return
        try {
          const target = new URL(req.url, 'http://localhost').searchParams.get('target') || ''
          if (!/^wss:\/\/speech\.platform\.bing\.com\//.test(target)) {
            clientSocket.destroy()
            return
          }
          const upstream = new URL(target)
          const lines = [
            `GET ${upstream.pathname}${upstream.search} HTTP/1.1`,
            `Host: ${upstream.host}`,
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Origin: ${EDGE_FORGED_HEADERS.Origin}`,
            `User-Agent: ${EDGE_FORGED_HEADERS['User-Agent']}`,
          ]
          for (let i = 0; i < req.rawHeaders.length; i += 2) {
            if (/^sec-websocket-(key|version|protocol|extensions)$/i.test(req.rawHeaders[i])) {
              lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
            }
          }
          const remote = tls.connect({ host: upstream.hostname, port: 443, servername: upstream.hostname }, () => {
            remote.write(`${lines.join('\r\n')  }\r\n\r\n`)
            if (head?.length) remote.write(head)
          })
          clientSocket.setNoDelay(true)
          clientSocket.pipe(remote)
          remote.pipe(clientSocket)
          console.log(`[ws-proxy] ${new Date().toLocaleTimeString()} → ${upstream.host}${upstream.pathname.slice(0, 40)}…（伪造 Edge 头）`)
          const kill = () => {
            clientSocket.destroy()
            remote.destroy()
          }
          clientSocket.on('error', (e) => console.warn('[ws-proxy] client err:', e.message))
          clientSocket.on('close', kill)
          remote.on('error', (e) => console.warn('[ws-proxy] upstream err:', e.message))
          remote.on('close', kill)
        }
        catch {
          clientSocket.destroy()
        }
      })

      server.middlewares.use('/__proxy', async (req, res) => {
        const targetUrl = decodeURIComponent((req.url || '').slice(1))
        if (!targetUrl || !targetUrl.startsWith('http')) {
          res.statusCode = 400
          res.end('Missing target URL')
          return
        }

        try {
          const forwardHeaders: Record<string, string> = Object.fromEntries(
            Object.entries(req.headers as Record<string, string>)
              .filter(([k]) => !['host', 'connection', 'cookie', 'origin', 'referer', 'accept-encoding'].includes(k)),
          )
          // Bilibili UGC 音视频流 CDN 强校验 Referer，缺则 403。
          // CDN 域名极分散（bilivideo.com/.cn、mcdn.bilivideo.cn、mountaintoys.cn、akamaized.net
          // 等各种第三方边缘节点），靠域名白名单永远列不全；改用 path 特征 /upgcxcode/
          // （b 站 UGC 流专属路径，多年稳定）做主判定，bilivideo.* / akamaized 兜底。
          if (targetUrl.includes('/upgcxcode/')
            || targetUrl.includes('bilivideo.com')
            || targetUrl.includes('bilivideo.cn')
            || targetUrl.includes('akamaized.net')) {
            forwardHeaders.Referer = 'https://www.bilibili.com'
            forwardHeaders['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
          }
          // 夸克 biz.quark.cn 有反爬校验：注入 Referer/UA。注意 forwardHeaders 的 key
          // 来自 Node 规范化后的小写 req.headers，这里用小写 key 直接覆盖浏览器 UA，
          // 避免出现 'user-agent' 与 'User-Agent' 两个 key 被 fetch 合并成畸形 UA。
          // （适配器设置的 Referer 会被上面的过滤名单丢掉，故由 proxy 补）
          if (targetUrl.includes('quark.cn')) {
            forwardHeaders.referer = 'https://vt.quark.cn/'
            forwardHeaders['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
          }
          // 豆瓣移动端 API（m.douban.com rexxar interests）校验 Referer，缺失直接 400：
          // 代理补 referer + UA（小写 key 覆盖浏览器默认，避免双 key 冲突）。
          // （shared douban.ts 里设的 Referer 会被上面的过滤名单丢掉，故由 proxy 补）
          if (targetUrl.includes('m.douban.com')) {
            forwardHeaders.referer = 'https://m.douban.com/'
            forwardHeaders['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
          }
          // 豆瓣图床 doubanio.com（用户头像）反盗链：Referer 必须是豆瓣域名，否则 418 (I'm a teapot)。
          if (targetUrl.includes('doubanio.com')) {
            forwardHeaders.referer = 'https://www.douban.com/'
            forwardHeaders['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
          }
          // 懒人听书（音频节目库）AJAX 接口三件套校验：X-Requested-With + Referer + 移动 UA，
          // 缺任意一个都返回 {"status":2,"msg":"参数非法"}（2026-09-05 curl 实测）。
          // 浏览器侧 XHR 无法设置 Referer/User-Agent（forbidden headers），且上面的过滤名单
          // 也会丢掉 referer，故由 proxy 统一补齐（x-requested-with 浏览器能发则透传，这里覆盖兜底）。
          if (targetUrl.includes('lrts.me')) {
            forwardHeaders['x-requested-with'] = 'XMLHttpRequest'
            forwardHeaders.referer = 'https://m.lrts.me/'
            forwardHeaders['user-agent'] = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
          }
          let reqBody: Buffer | undefined
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            const chunks: Uint8Array[] = []
            for await (const chunk of req) chunks.push(chunk)
            reqBody = Buffer.concat(chunks)
          }
          // 默认 12s 超时：目标慢响应/挂起时主动中断。比浏览器侧 uni.request 的 15s 超时更早
          // 失败（返回 502），配合上游 adapter 的重试更快恢复，也避免 Node 端 fetch 长时间挂起。
          // LLM 聊天 API（OpenCode Go / DeepSeek 等）非流式响应可能超过 12s，放宽到 120s。
          const LLM_PROXY_TIMEOUT_MS = 120000
          const isLLMHost = /opencode\.ai|deepseek\.com|moonshot\.cn|dashscope\.aliyuncs\.com|bigmodel\.cn|localhost:11434/i.test(targetUrl)
          // EPG .gz 等大载荷对齐 epg store 的 60s 超时——12s 会在慢链路上截断多 MB 下载，
          // dev 环境 gz EPG 永远拉不完（epg store 放宽的 timeout 到不了 proxy 这层）
          const isBigGz = /\.gz(?:[?#]|$)/i.test(targetUrl)
          const proxyTimeout = isLLMHost ? LLM_PROXY_TIMEOUT_MS : isBigGz ? 60000 : 12000
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), proxyTimeout)
          try {
            // 公网目标统一跟随本地代理（与 desktop 跟随系统代理一致）；localhost/私网直连
            const upstreamDisp = isDirectBypassHost(targetUrl) ? undefined : await upstreamProxyDispatcher()
            const resp = await fetch(targetUrl, {
              method: req.method || 'GET',
              headers: forwardHeaders,
              body: reqBody as unknown as BodyInit,
              signal: controller.signal,
              ...(upstreamDisp ? { dispatcher: upstreamDisp } : {}),
            })
            res.setHeader('Access-Control-Allow-Origin', '*')
            res.setHeader('Access-Control-Allow-Methods', '*')
            res.setHeader('Access-Control-Allow-Headers', '*')
            resp.headers.forEach((v, k) => {
              if (!['content-encoding', 'content-length'].includes(k)) res.setHeader(k, v)
            })
            res.statusCode = resp.status
            const respContentType = resp.headers.get('content-type') || ''
            // m3u8/m3u 播放列表：需要整包读取做 URI 重写，其余响应（含 SSE text/event-stream）
            // 直接流式透传 —— LLM 聊天必须增量回传，整包 arrayBuffer 会等到上游全部生成完才发。
            // 再包成 /__proxy/ 前缀。否则 yb-video 的 hls.js 在浏览器里直接 fetch
            // 这些 .ts/.m3u8 子 URL 会撞 CORS（chrome/H5 不走 vite 代理）。
            // 例：
            //   #EXT-X-STREAM-INF:BANDWIDTH=...
            //   01.m3u8?msisdn=...
            // →
            //   #EXT-X-STREAM-INF:BANDWIDTH=...
            //   /__proxy/http%3A%2F%2Fcdn.example.com%3A8080%2F...%2F01.m3u8%3Fmsisdn%3D...
            if (/mpegurl|m3u8/i.test(respContentType)) {
              const respBody = await resp.arrayBuffer()
              const text = Buffer.from(respBody).toString('utf-8')
              // IPTV 频道清单 m3u（只有 #EXTM3U/#EXTINF，无任何 #EXT-X- 标签）是给解析器消费的
              // 源列表，不是给 hls.js 播的 HLS 播放列表 —— URI 改写会把每个频道 URL 包成
              // /__proxy/ 相对路径 → parseM3uSource 全部丢弃 → H5 直播模块 0 频道
              // （desktop proxyUrl 原样返回不走这里，所以只有 H5 坏）。
              // HLS 播放列表一定含 #EXT-X- 标签（master: #EXT-X-STREAM-INF；media:
              // #EXT-X-TARGETDURATION/#EXT-X-ENDLIST 等），据此区分。
              const isHlsPlaylist = /#EXT-X-/i.test(text)
              let rewritten = text
              if (isHlsPlaylist) {
                // base 必须用 m3u8 自己的 URL（fetch follow redirect 后的 response.url），
                // 不是被代理的 targetUrl（channel URL）。否则相对路径会基于 channel 域名解析，
                // 拼出 `http://192.168.9.101:1234/01.m3u8?...` 这种不存在的地址。
                const baseUrl = resp.url || targetUrl
                // ad 过滤白名单(只对 feifei 系广告注入器生效,见 rewriteM3U8Text)
                const hostname = new URL(targetUrl).hostname
                rewritten = rewriteM3U8Text(text, baseUrl, hostname)
              }
              // 用文本类型覆盖透传的 m3u8 content-type，避免浏览器 charset 推断走偏
              res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
              // 覆盖透传的 cache-control：上游常回 max-age 很大（如 2592000 = 30 天），
              // 浏览器会把带广告的旧播放列表缓存住，广告过滤修好后也一直命中缓存看不到
              // 效果。播放列表必须每次重新请求 + 重新过滤，故强制 no-store。
              res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
              res.end(rewritten)
              return
            }
            // 其余响应（JSON、SSE）流式透传，不缓冲 —— browser fetch ReadableStream 才能增量收到
            res.setHeader('Cache-Control', resp.headers.get('cache-control') || 'no-cache')
            if (resp.body) {
              const nodeStream = Readable.fromWeb(resp.body as any)
              nodeStream.pipe(res)
            }
            else {
              res.end()
            }
          }
          finally {
            clearTimeout(timer)
          }
        }
        catch (e: any) {
          res.statusCode = 502
          res.end(e.message || 'Proxy error')
        }
      })
    },
  }
}

function inlineZPagingI18n(): Plugin {
  return {
    name: 'inline-z-paging-i18n',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('z-paging') || !id.split('?')[0].endsWith('i18n/index.js')) return
      const dir = id.split('?')[0].replace('index.js', '')
      try {
        const en = JSON.parse(readFileSync(`${dir}en.json`, 'utf-8'))
        const zhHans = JSON.parse(readFileSync(`${dir}zh-Hans.json`, 'utf-8'))
        const zhHant = JSON.parse(readFileSync(`${dir}zh-Hant.json`, 'utf-8'))
        return `export default ${JSON.stringify({ en, 'zh-Hans': zhHans, 'zh-Hant': zhHant })}`
      }
      catch {}
    },
  }
}

export default async ({ mode }: { mode: string }) => {
  const UnoCSS = (await import('unocss/vite')).default
  const env = loadEnv(mode, process.cwd(), '')

  return defineConfig({
    // H5 dev server 端口：避开 Vite(5173) / Webpack(8080) / Next(3000) 等常见默认，
    // 降低与其它本地服务/开发项目撞端口的概率。strictPort=true：端口被占用时直接
    // 报错而不是自动递增，保证 /__proxy/ 路径与 H5 调试地址始终固定。
    server: {
      port: 9423,
      strictPort: true,
      watch: {
        // macOS Sequoia 内核级 fd 上限 ~61429（kern.maxfilesperproc），低于 ulimit -Sn 报告的值。
        // chokidar 用 fs.watch（kqueue）时每个目录消耗一个 fd，monorepo 启动瞬间 fd 耗尽 → EMFILE。
        // 用 polling 替代原生 kqueue watch，不占 fd，代价是 HMR 延迟 ~300ms（可接受）。
        usePolling: true,
        interval: 300,
      },
    },
    // workspace 包排除预构建：@zplayer/shared 经 pnpm 软链进 apps/mobile/node_modules，
    // 预打包产物（.vite/deps/@zplayer_shared_*.js）感知不到软链源码的修改——改 shared 后
    // H5 dev 一直供旧代码（HMR 与重启都不触发重新预构建，重启前须删 .vite 缓存）。
    // 排除后走源码模块图，重启 dev server 即生效（2026-09-05 TTS 日志排障时定位）。
    // include：shared 源码里的 CJS 依赖（crypto-js/md5/node-html-parser）脱离预构建后
    // 没有 CJS→ESM 互操作，必须按 vite 官方「linked-dep > cjs-dep」语法显式预构建，
    // 否则报 `does not provide an export named 'default'`（kugou.ts:1 crypto-js）。
    optimizeDeps: {
      exclude: ['@zplayer/shared', '@zplayer/m3u8-strip'],
      include: ['@zplayer/shared > crypto-js', '@zplayer/shared > md5', '@zplayer/shared > node-html-parser'],
    },
    define: {
      __MUSIC__: JSON.stringify(env.VITE_BUILD !== 'video'),
      __NOVEL__: JSON.stringify(env.VITE_BUILD !== 'video'),
      __COMIC__: JSON.stringify(env.VITE_BUILD !== 'video'),
      __AUDIO__: JSON.stringify(env.VITE_BUILD !== 'video'),
    },
    plugins: [
      corsProxyPlugin(),
      inlineZPagingI18n(),
      UniHelperManifest(),
      UniHelperPages({
        dir: 'src/pages',
        dts: 'src/uni-pages.d.ts',
        subPackages: ['src/pages-sub'],
        exclude: ['**/components/**/*.*'],
      }),
      UniHelperLayouts(),
      UniHelperComponents({
        resolvers: [WotResolver()],
        dts: 'src/components.d.ts',
        dirs: ['src/components'],
        directoryAsNamespace: true,
      }),
      {
        // uni-app 的 App 平台输出固定为 iife 且显式 inlineDynamicImports:false，
        // 源码里的动态 import() 会触发 code-splitting → Rollup 拒绝 iife + 多 chunk。
        // 必须在 configResolved（uni-app 配置已合并之后）强制内联动态 import。
        name: 'zp-inline-dynamic-imports',
        enforce: 'post' as const,
        configResolved(c: any) {
          if (c.build?.rollupOptions?.output?.format === 'iife') {
            c.build.rollupOptions.output.inlineDynamicImports = true
            // uni-app 默认塞了空 manualChunks，它与 inlineDynamicImports 互斥
            delete c.build.rollupOptions.output.manualChunks
          }
        },
      },
      Uni(),
      AutoImport({
        imports: ['vue', 'pinia', 'uni-app', {
          from: 'wot-design-uni',
          imports: ['useToast', 'useMessage', 'useNotify'],
        }],
        dts: 'src/auto-imports.d.ts',
        dirs: ['src/composables', 'src/stores', 'src/utils', 'src/api'],
        vueTemplate: true,
      }),
      UnoCSS(),
    ],
  })
}
