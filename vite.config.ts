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
          let reqBody: Buffer | undefined
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            const chunks: Uint8Array[] = []
            for await (const chunk of req) chunks.push(chunk)
            reqBody = Buffer.concat(chunks)
          }
          const resp = await fetch(targetUrl, {
            method: req.method || 'GET',
            headers: forwardHeaders,
            body: reqBody as unknown as BodyInit,
          })
          res.setHeader('Access-Control-Allow-Origin', '*')
          res.setHeader('Access-Control-Allow-Methods', '*')
          res.setHeader('Access-Control-Allow-Headers', '*')
          resp.headers.forEach((v, k) => {
            if (!['content-encoding', 'content-length'].includes(k)) res.setHeader(k, v)
          })
          res.statusCode = resp.status
          const respBody = await resp.arrayBuffer()
          res.end(Buffer.from(respBody))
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
    },
    // cheerio 1.x 依赖链中 htmlparser2/parse5 用 `entities/decode`、`entities/escape` 深导入。
    // 当前 pnpm 解析到 entities@4（exports 不含这两个 specifier），esbuild 严格解析会失败。
    // 1) alias 把深导入重定向到 v4 实际暴露的路径；
    // 2) exclude 预打包让 cheerio 在运行时走 CJS 入口。
    resolve: {
      alias: [
        { find: 'entities/decode', replacement: 'entities/lib/esm/decode.js' },
        { find: 'entities/escape', replacement: 'entities/lib/esm/escape.js' },
      ],
    },
    optimizeDeps: {
      exclude: ['cheerio', 'parse5', 'htmlparser2'],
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
