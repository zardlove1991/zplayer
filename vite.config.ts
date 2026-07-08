import Uni from '@dcloudio/vite-plugin-uni'
import UniHelperComponents from '@uni-helper/vite-plugin-uni-components'
import { WotResolver } from '@uni-helper/vite-plugin-uni-components/resolvers'
import UniHelperLayouts from '@uni-helper/vite-plugin-uni-layouts'
import UniHelperManifest from '@uni-helper/vite-plugin-uni-manifest'
import UniHelperPages from '@uni-helper/vite-plugin-uni-pages'
import AutoImport from 'unplugin-auto-import/vite'
import { readFileSync } from 'node:fs'
import { loadEnv } from 'vite'
import type { Plugin } from 'vite'
import { defineConfig } from 'vite'

/**
 * m3u8 文本改写 + 已知广告注入器的段过滤。
 *
 * 设计:
 * - 通用 URI 行(非 # 开头且以 http(s):// 开头)统一走 /__proxy/ 重写
 * - 已知 CDN(目前 feifei-kan 系)有广告注入器:用成对的 #EXT-X-DISCONTINUITY 包夹
 *   一段广告(实测 5 段 / ~20s / 时长组合 4.87/3.33/6.37/1.73/3.33)
 * - 5 个安全保险:
 *   1. 域白名单(只对 feifei-kan.com 生效,其他源 0 误杀)
 *   2. 段数上限(>10 段不删,避免误伤合法长 discontinuity 区段)
 *   3. 时长上限(>60s 不删)
 *   4. 未配对(文末还开着 pendingAd)→ 整体回滚到无 ad 过滤版本
 *   5. 控制台日志(实际删除段数 + 文件名,方便 H5 dev 时核对)
 *
 * 不命中域 → 退化为纯 URI 重写,行为与改动前一致(向后兼容)。
 *
 * 与 src/utils/m3u8-ad-strip.ts::stripM3u8Ads 的关系 (Plan C, 2026-06-29):
 * - 主条 strip 现在在 src/pages-sub/player/index.vue 父端做 (跑 stripM3u8Ads,
 *   包成 Blob URL 喂 hls.js), 这里退化为 H5 dev 的兜底 (H5 dev 父端在
 *   /__proxy/... 路径上会跳过 prep, m3u8 经 vite proxy 透传时由本函数 strip + URI 重写)
 * - 算法核心一致, 改这里记得改 @/utils/m3u8-ad-strip.ts
 * - 算法是幂等的: 已经被父端 strip 过的 m3u8 再过一次本函数 = no-op
 */
function rewriteM3U8Text(text: string, baseUrl: string, hostname: string): string {
  const lines = text.split('\n')
  // 广告注入器白名单: feifei 系 CDN 模板会在 m3u8 中插入
  // "两个 #EXT-X-DISCONTINUITY + 5 段广告" 模式。已确认 feifei-kan.com /
  // feifei-video.com 命中该模式（不同实例同一广告系统）。命中域 → 启用 ad-strip。
  // 不命中 → 退化为纯 URI 重写，行为与改动前一致（向后兼容）。
  const isAdCdn = /feifei|ffzy/.test(hostname)

  const rewriteUri = (line: string): string => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) return line
    try {
      // 关键: 不能直接 new URL(ref, base).toString() — WHATWG 不继承 base 的 query,
      // 会丢 master 的鉴权 (sign / expire / msisdn) / catchup (playbackbegin / playbackend)
      // 参数, 变体和分片 URL 返回 4xx。下面合并 base query 进 variant, master 优先。
      const absolute = new URL(trimmed, baseUrl)
      const masterQsIdx = baseUrl.indexOf('?')
      if (masterQsIdx !== -1) {
        const masterQs = baseUrl.slice(masterQsIdx + 1).split('#')[0]
        const variantQs = absolute.search ? absolute.search.slice(1) : ''
        const merged = new URLSearchParams(masterQs)
        if (variantQs) {
          for (const [k, v] of new URLSearchParams(variantQs)) {
            if (!merged.has(k)) merged.set(k, v)  // master 优先
          }
        }
        const qs = merged.toString()
        if (qs) absolute.search = `?${qs}`
      }
      return `/__proxy/${encodeURIComponent(absolute.toString())}`
    }
    catch {
      return line
    }
  }

  // 非白名单域:不加载 ad 过滤逻辑,纯 URI 重写
  if (!isAdCdn) return lines.map(rewriteUri).join('\n')

  const out: string[] = []
  let firstDiscSeen = false
  let pendingAd = false
  let adBuffer: string[] = []
  let adDur = 0
  let strippedTotal = 0

  for (const line of lines) {
    const trimmed = line.trim()

    if (trimmed === '#EXT-X-DISCONTINUITY') {
      if (!firstDiscSeen) {
        // HLS VOD 起始标记,保留
        firstDiscSeen = true
        out.push(line)
        continue
      }
      if (!pendingAd) {
        // 进入广告区(第一个 disc 不输出,缓存后续段)
        pendingAd = true
        adBuffer = []
        adDur = 0
      }
      else {
        // 退出广告区(第二个 disc 也不输出)
        const segCount = adBuffer.filter(l => l.trim() && !l.trim().startsWith('#')).length
        if (segCount > 0 && segCount <= 10 && adDur <= 60) {
          // 保险通过:整段丢弃
          strippedTotal += segCount
        }
        else {
          // 保险失败(段数超限 / 时长超限 / 0 段):回滚,flush buffer
          for (const l of adBuffer) out.push(l)
        }
        pendingAd = false
        adBuffer = []
      }
      continue
    }

    if (pendingAd) {
      adBuffer.push(line)
      const m = trimmed.match(/^#EXTINF:([0-9.]+)/)
      if (m) adDur += parseFloat(m[1])
      continue
    }

    out.push(rewriteUri(line))
  }

  // 文末 pendingAd 仍为 true → 未配对(异常),整体回滚
  if (pendingAd) {
    console.log(`[vite proxy] ad-strip: unpaired #EXT-X-DISCONTINUITY at end of ${baseUrl.split('/').pop()}, skipping strip`)
    return lines.map(rewriteUri).join('\n')
  }

  if (strippedTotal > 0) {
    const short = baseUrl.split('?')[0].split('/').pop() || 'm3u8'
    console.log(`[vite proxy] ad-strip: removed ${strippedTotal} ad segments from ${short}`)
  }

  return out.join('\n')
}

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
          // Bilibili CDN requires specific Referer and User-Agent
          if (targetUrl.includes('bilivideo.com') || targetUrl.includes('akamaized.net')) {
            forwardHeaders['Referer'] = 'https://www.bilibili.com'
            forwardHeaders['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
          }
          // 夸克 biz.quark.cn 有反爬校验：注入 Referer/UA。注意 forwardHeaders 的 key
          // 来自 Node 规范化后的小写 req.headers，这里用小写 key 直接覆盖浏览器 UA，
          // 避免出现 'user-agent' 与 'User-Agent' 两个 key 被 fetch 合并成畸形 UA。
          // （adapter 在 quarkrank.ts 里设的 Referer 会被上面的过滤名单丢掉，故由 proxy 补）
          if (targetUrl.includes('quark.cn')) {
            forwardHeaders['referer'] = 'https://vt.quark.cn/'
            forwardHeaders['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
          }
          let reqBody: Buffer | undefined
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            const chunks: Uint8Array[] = []
            for await (const chunk of req) chunks.push(chunk)
            reqBody = Buffer.concat(chunks)
          }
          // 12s 超时：目标慢响应/挂起时主动中断。比浏览器侧 uni.request 的 15s 超时更早
          // 失败（返回 502），配合上游 adapter 的重试更快恢复，也避免 Node 端 fetch 长时间挂起
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 12000)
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
            const respBody = await resp.arrayBuffer()
            // m3u8/m3u 播放列表：把每行 URI（不是 # 开头的）解析为绝对 URL，
            // 再包成 /__proxy/ 前缀。否则 yb-video 的 hls.js 在浏览器里直接 fetch
            // 这些 .ts/.m3u8 子 URL 会撞 CORS（chrome/H5 不走 vite 代理）。
            // 例：
            //   #EXT-X-STREAM-INF:BANDWIDTH=...
            //   01.m3u8?msisdn=...
            // →
            //   #EXT-X-STREAM-INF:BANDWIDTH=...
            //   /__proxy/http%3A%2F%2Fhlszymgsplive.miguvideo.com%3A8080%2F...%2F01.m3u8%3Fmsisdn%3D...
            const respContentType = resp.headers.get('content-type') || ''
            if (/mpegurl|m3u8/i.test(respContentType)) {
              const text = Buffer.from(respBody).toString('utf-8')
              // base 必须用 m3u8 自己的 URL（fetch follow redirect 后的 response.url），
              // 不是被代理的 targetUrl（channel URL）。否则相对路径会基于 channel 域名解析，
              // 拼出 `http://192.168.9.101:1234/01.m3u8?...` 这种不存在的地址。
              const baseUrl = resp.url || targetUrl
              // ad 过滤白名单(只对 feifei-kan.com 系广告注入器生效,见 rewriteM3U8Text)
              const hostname = new URL(targetUrl).hostname
              const rewritten = rewriteM3U8Text(text, baseUrl, hostname)
              // 用文本类型覆盖透传的 m3u8 content-type，避免浏览器 charset 推断走偏
              res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
              res.end(rewritten)
              return
            }
            res.end(Buffer.from(respBody))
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
    define: {
      __MUSIC__: JSON.stringify(env.VITE_BUILD !== 'video'),
      __NOVEL__: JSON.stringify(env.VITE_BUILD !== 'video'),
      // 是否内置默认视频源（src/stores/default-sites.json）。
      // build:h5:no-default / build:app:no-default 时设 VITE_DEFAULT_SOURCES=false，
      // 此处置 false：loadDefaultSites() 直接返回空，JSON 也会被 tree-shake 掉。
      __INCLUDE_DEFAULT_SOURCES__: JSON.stringify(env.VITE_DEFAULT_SOURCES !== 'false'),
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
      Uni(),
      AutoImport({
        imports: ['vue', '@vueuse/core', 'pinia', 'uni-app', {
          from: 'wot-design-uni',
          imports: ['useToast', 'useMessage', 'useNotify'],
        }, {
          from: 'alova/client',
          imports: ['usePagination', 'useRequest'],
        }],
        dts: 'src/auto-imports.d.ts',
        dirs: ['src/composables', 'src/stores', 'src/utils', 'src/api'],
        vueTemplate: true,
      }),
      UnoCSS(),
    ],
  })
}
