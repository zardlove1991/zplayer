import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import UnoCSS from '@unocss/vite'
import path from 'node:path'
import { Readable } from 'node:stream'
import { stripM3u8Ads, defaultRewriteUri } from '../../packages/m3u8-strip/src'

// 端口 2001：避开 desktop dev 的 2000 与 H5 dev 的 9423。
// Capacitor live-reload（server.url 指向本 dev server 或 adb reverse）与浏览器开发同一端口。

/**
 * m3u8 文本改写（浏览器 dev 兜底）：与 apps/mobile/vite.config.ts 的 rewriteM3U8Text 同源。
 * 相对路径 import @zplayer/m3u8-strip 源码，绕过 vite 加载 config 时的 esbuild externalize-deps
 * （Task 3 Gap 8，mobile 已验证该模式）。算法真相源在 packages/m3u8-strip/src/index.ts。
 */
function rewriteM3U8Text(text: string, baseUrl: string, hostname: string): string {
  const rewriteUri = (line: string) => defaultRewriteUri(line, baseUrl, (u: string) => `/__proxy/${encodeURIComponent(u)}`)
  return stripM3u8Ads(text, { baseUrl, hostname, rewriteUri, logTag: 'tv proxy ad-strip' })
}

/**
 * /__proxy/ CORS 代理中间件（浏览器 dev 用）：从 apps/mobile/vite.config.ts 移植的精简版。
 * Node 侧转发不受 CORS/ATS 限制，并可补 Referer/UA（豆瓣/夸克/B站防盗链）。
 * 与 mobile 版的差异：去掉了 TMDB 本地代理探测（TV MVP 无 TMDB 场景，shared 里 Key 留空自动降级）。
 * Capacitor 真机态不走这里 —— 请求由 CapacitorHttp 原生层发出（见 src/api/http.ts）。
 */
function corsProxyPlugin(): Plugin {
  return {
    name: 'cors-proxy',
    configureServer(server) {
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
          // B站 CDN 强校验 Referer（路径特征 /upgcxcode/ + bilivideo 域名兜底）
          if (targetUrl.includes('/upgcxcode/')
            || targetUrl.includes('bilivideo.com')
            || targetUrl.includes('bilivideo.cn')
            || targetUrl.includes('akamaized.net')) {
            forwardHeaders['Referer'] = 'https://www.bilibili.com'
            forwardHeaders['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
          }
          // 夸克反爬：小写 key 覆盖，避免与透传的浏览器 UA 合并成畸形 UA
          if (targetUrl.includes('quark.cn')) {
            forwardHeaders['referer'] = 'https://vt.quark.cn/'
            forwardHeaders['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
          }
          // 豆瓣分类浏览（批次 G discover）：movie.douban.com 校验豆瓣域 Referer + Chrome UA
          if (targetUrl.includes('movie.douban.com/j/search_subjects')) {
            forwardHeaders['referer'] = 'https://movie.douban.com/explore'
            forwardHeaders['user-agent'] = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
          }
          // 豆瓣移动端 API 校验 Referer，缺失直接 400
          if (targetUrl.includes('m.douban.com')) {
            forwardHeaders['referer'] = 'https://m.douban.com/'
            forwardHeaders['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
          }
          // 豆瓣图床反盗链（418）
          if (targetUrl.includes('doubanio.com')) {
            forwardHeaders['referer'] = 'https://www.douban.com/'
            forwardHeaders['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
          }

          let reqBody: Buffer | undefined
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            const chunks: Uint8Array[] = []
            for await (const chunk of req) chunks.push(chunk as Uint8Array)
            reqBody = Buffer.concat(chunks)
          }

          const controller = new AbortController()
          // EPG .gz 等大载荷对齐 epg store 的 60s 超时——12s 会在慢链路上截断多 MB 下载
          const isBigGz = /\.gz(?:[?#]|$)/i.test(targetUrl)
          const timer = setTimeout(() => controller.abort(), isBigGz ? 60000 : 12000)
          try {
            const resp = await fetch(targetUrl, {
              method: req.method || 'GET',
              headers: forwardHeaders,
              body: reqBody as unknown as BodyInit,
              signal: controller.signal,
            })
            res.setHeader('Access-Control-Allow-Origin', '*')
            res.setHeader('Access-Control-Allow-Methods', '*')
            res.setHeader('Access-Control-Allow-Headers', '*')
            resp.headers.forEach((v, k) => {
              if (!['content-encoding', 'content-length'].includes(k)) res.setHeader(k, v)
            })
            res.statusCode = resp.status
            const respContentType = resp.headers.get('content-type') || ''
            // m3u8/m3u 播放列表：先嗅探 #EXT-X- 再决定是否改写。IPTV 频道清单 m3u
            // （只有 #EXTM3U/#EXTINF，无任何 #EXT-X- 标签）是给解析器消费的源列表，
            // 不是给 hls.js 播的 HLS 播放列表 —— 无条件改写会把每个频道 URL 包成
            // /__proxy/ 相对路径 → parseM3uSource 全部丢弃 → 直播模块 0 频道
            // （mobile 2026-08-30 修过同款 bug，TV 副本此前漏同步，2026-09 审计 P0-4 补齐）。
            // HLS 播放列表一定含 #EXT-X- 标签（master: #EXT-X-STREAM-INF；media:
            // #EXT-X-TARGETDURATION/#EXT-X-ENDLIST 等），据此区分。
            if (/mpegurl|m3u8/i.test(respContentType)) {
              const respBody = await resp.arrayBuffer()
              const text = Buffer.from(respBody).toString('utf-8')
              const isHlsPlaylist = /#EXT-X-/i.test(text)
              let rewritten = text
              if (isHlsPlaylist) {
                // m3u8 整包读取做广告过滤 + 子 URL 重写回 /__proxy/（hls.js 在浏览器里
                // 直接拉相对 .ts 会撞 CORS，必须重写）。base 用重定向后的 resp.url，不用 targetUrl。
                const baseUrl = resp.url || targetUrl
                const hostname = new URL(targetUrl).hostname
                rewritten = rewriteM3U8Text(text, baseUrl, hostname)
              }
              res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
              res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
              res.end(rewritten)
              return
            }
            // 其余响应（JSON 等）流式透传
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
          if (e?.name === 'AbortError') {
            res.statusCode = 502
            res.end('Proxy timeout')
          }
          else {
            res.statusCode = 502
            res.end('Proxy error: ' + String(e?.message || e))
          }
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [
    vue(),
    // style.css 已改 @unocss/reset/tailwind.css，工具类由 UnoCSS presetWind 接管，
    // 原 @tailwindcss/vite 插件（依赖 @import "tailwindcss"）已无输入，移除。
    // 共享 shortcuts/主题在 app-core/uno.config.ts；vite root 在 apps/tv，
    // UnoCSS 默认向上查找不会进 packages/，必须显式指定 configFile
    UnoCSS({ configFile: path.resolve(__dirname, '../../packages/app-core/uno.config.ts') }),
    corsProxyPlugin(),
  ],
  resolve: {
    alias: {
      // 注意：alias 是全局的 —— @zplayer/app-core 包内禁止写 '@/xxx'，否则会被解析成 apps/tv/src/xxx。
      '@': path.resolve(__dirname, 'src'),
    },
    // Monorepo 双 pinia 黑屏坑（desktop 已踩）：shared 与 app 各自解析一份 pinia 时，
    // shared store 用错 activePinia → undefined._s。强制统一解析到本包副本。
    // naive-ui 为引入 app-core 后新增：包内组件（SearchInput）用到 NInput，不 dedupe 会打出两份 naive-ui。
    dedupe: ['pinia', 'pinia-plugin-persistedstate', 'vue', 'naive-ui'],
  },
  optimizeDeps: {
    // app-core 是 workspace 源码包（exports 直接指向 .ts / .vue），必须排除预打包：
    // esbuild 预打包不会走 plugin-vue，包内 SearchInput.vue 会解析失败。
    exclude: ['@zplayer/app-core'],
  },
  build: {
    rollupOptions: {
      output: {
        // 拆大件：播放器（dplayer+hls.js ~1MB）与 UI 库单独成 chunk，业务代码改动时不整包重下
        manualChunks: {
          'vendor-player': ['dplayer', 'hls.js'],
          'vendor-ui': ['naive-ui'],
        },
      },
    },
  },
  server: {
    // live-reload 需要局域网可访问（默认 0.0.0.0）；介意暴露代理可 TV_DEV_HOST=127.0.0.1 + adb reverse
    host: process.env.TV_DEV_HOST || '0.0.0.0',
    port: 2001,
    strictPort: true,
    // app-core 在 workspace 根之外（相对本 app），dev server 默认 fs 限制会拦截其源码请求
    fs: {
      allow: [path.resolve(__dirname, '../..')],
    },
  },
})
