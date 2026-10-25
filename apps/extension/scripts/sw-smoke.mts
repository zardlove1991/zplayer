// 批1 端到端冒烟（仓库 smoke 传统：起假服务 → 真链路穿透 → 断言）。
// 覆盖面：TVBox 导入管线（源模块，与 options 页同一段代码的各环节）+ 聚合搜索（**构建产物** dist/service-worker-loader.js）。
// 用法：npx tsx scripts/sw-smoke.mts（需先 pnpm build 产 dist）
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

// ---------- 假服务：CMS(t1) + TVBox 订阅 ----------
let cmsHits = 0
const fakeCmsPayload = {
  code: 1,
  page: 1,
  pagecount: 1,
  total: 2,
  list: [
    { vod_id: 101, vod_name: '测试剧场版', vod_pic: 'https://pic.example.com/101.jpg', vod_remarks: 'HD' },
    { vod_id: 102, vod_name: '测试连续剧', vod_pic: 'https://pic.example.com/102.jpg', vod_remarks: '更新至10集' },
  ],
}

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (url.pathname === '/api.php') {
    const ac = url.searchParams.get('ac')
    const wd = url.searchParams.get('wd') || ''
    if (ac === 'videolist' && wd) {
      cmsHits++
      const hit = wd.includes('测试')
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(hit ? fakeCmsPayload : { code: 1, list: [] }))
      return
    }
    if (ac === 'detail') {
      const ids = url.searchParams.get('ids') || ''
      // 只认 101——404 用例要拿到空 list 走 adapter 的 Video not found 分支
      if (ids !== '101') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ code: 1, list: [] }))
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        code: 1,
        list: [{
          vod_id: 101,
          vod_name: '测试剧场版',
          vod_pic: 'https://pic.example.com/101.jpg',
          vod_play_from: 'ffzy',
          // 两个集的复合串（# 分集），集地址为直链形态
          vod_play_url: '第1集$https://cdn.example.com/s1/index.m3u8#第2集$https://cdn.example.com/s2/index.m3u8?sign=x',
        }],
      }))
      return
    }
  }
  if (url.pathname === '/tvbox.json') {
    // 三个 site：type1 可映射 / type3 drpy（无网关应跳过）/ type4（应跳过）
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({
      sites: [
        { key: 'fake1', name: '假源一', type: 1, api: `${base}/api.php` },
        { key: 'drpy1', name: 'drpy源', type: 3, api: './drpy2.min.js', ext: './script.js' },
        { key: 'skip4', name: 'type4源', type: 4, api: 'whatever' },
      ],
    }))
    return
  }
  res.statusCode = 404
  res.end('not found')
})

await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const port = (server.address() as { port: number }).port
const base = `http://127.0.0.1:${port}`

// ---------- chrome 全局桩（必须在 import 构建产物之前装好）----------
const store = new Map<string, unknown>()
let listener: ((msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown) | undefined
;(globalThis as any).chrome = {
  runtime: {
    onMessage: {
      addListener: (fn: typeof listener) => {
        listener = fn
      },
    },
    onConnect: {
      addListener: (fn: (port: any) => void) => {
        ;(globalThis as any).__zpOnConnect = fn
      },
    },
  },
  storage: {
    local: {
      // loadSites 按数组 key 一次读两层（本地/桌面），桩按数组语义逐 key 应答
      get: async (keys: string | string[]) => {
        const arr = Array.isArray(keys) ? keys : [keys]
        return Object.fromEntries(arr.map(k => [k, store.get(k)]))
      },
      set: async (obj: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(obj)) store.set(k, v)
      },
    },
  },
}

const failures: string[] = []
function check(name: string, cond: boolean, detail?: unknown) {
  const mark = cond ? '✓' : '✗'
  console.log(`${mark} ${name}${detail !== undefined ? ` → ${JSON.stringify(detail).slice(0, 200)}` : ''}`)
  if (!cond) failures.push(name)
}

try {
  // ---------- ① TVBox 导入管线（源模块直跑，与 options 页同链）----------
  const { installExtensionHttp } = await import('../src/shared/http')
  const { fetchTvboxConfig, parseTvboxConfig, mapSiteToSite } = await import('@zplayer/shared/tvbox')
  const { subscriptionIdFromUrl, upsertSites } = await import('../src/shared/sites')

  installExtensionHttp()
  const configUrl = `${base}/tvbox.json`
  // tvbox.json 里的 api 地址写相对路径考验 resolveRelativeUrl + 绝对地址两种形态都过一遍
  const text = await fetchTvboxConfig(configUrl)
  const parsed = parseTvboxConfig(text, configUrl)
  check('tvbox 配置解析为 single', parsed.kind === 'single')
  if (parsed.kind !== 'single') throw new Error('冒烟配置被误判为多仓')

  const subId = subscriptionIdFromUrl(configUrl)
  const mapped = []
  const skipped: { name: string, reason: string }[] = []
  for (const raw of parsed.sites) {
    const r = mapSiteToSite(raw, subId, configUrl, '')
    if (r.ok) mapped.push(r.site)
    else skipped.push({ name: r.name, reason: r.reason })
  }
  check('可映射源 = 1（type1）', mapped.length === 1, mapped.length ? mapped.map(s => s.id) : { skipped: skipped.map(s => `${s.name}:${s.reason}`) })
  check('tvbox_fake1_* id 语义（订阅哈希稳定前缀）', mapped[0]?.id.startsWith(`tvbox_${subId}_fake1`))
  check('drpy 源跳过并标注（无网关）', skipped.some(s => s.name === 'drpy源' && s.reason.includes('网关')))
  check('type4 源跳过并标注', skipped.some(s => s.name === 'type4源' && s.reason.includes('type 4')))

  // ---------- ② 装载构建产物 SW ----------
  const loaderPath = path.join(ROOT, 'dist/service-worker-loader.js')
  await import(pathToFileURL(loaderPath).href)
  check('构建产物 SW 注册了 onMessage listener', typeof listener === 'function')

  // 把导入产物种进 storage（等价 options 保存后状态）
  store.set('zplayer:sites', upsertSites([], mapped))

  // ---------- ③ 聚合搜索（打构建产物的真实 listener）----------
  async function search(keyword: string) {
    return await new Promise<any>((resolve, reject) => {
      if (!listener) throw new Error('listener 未注册')
      const keepOpen = listener({ type: 'search', keyword }, {}, resolve)
      if (keepOpen !== true) reject(new Error('listener 未保活通道（return true 缺失）'))
      setTimeout(() => reject(new Error('搜索 15s 超时')), 15000)
    })
  }

  const hit = await search('测试')
  check('搜索回复 ok', hit?.ok === true)
  check('sourceCount = 1', hit?.sourceCount === 1)
  check('命中 2 条', hit?.hits?.length === 2, hit?.hits?.map((h: any) => h.video.name))
  check('字段映射完整（name/pic/last）', hit?.hits?.[0]?.video?.name === '测试剧场版' && hit?.hits?.[0]?.video?.last === 'HD')
  check('siteName 回传', hit?.hits?.[0]?.siteName === '假源一')
  check('CMS 收到真实请求（ac=videolist&wd=）', cmsHits >= 1, { cmsHits })

  const miss = await search('不存在的关键词')
  check('未命中回空数组（不报错）', miss?.ok === true && miss?.hits?.length === 0)

  const empty = await search('   ')
  // 前两次搜索（命中+未命中）各打一次 CMS，空关键词必须短路不打：cmsHits 恒为 2
  check('空关键词短路（CMS 未被打）', empty?.ok === true && empty?.hits?.length === 0 && cmsHits === 2, { cmsHits })

  // ---------- ④ 重复导入幂等 ----------
  const again = []
  for (const raw of parsed.sites) {
    const r = mapSiteToSite(raw, subId, configUrl, '')
    if (r.ok) again.push(r.site)
  }
  const existing = store.get('zplayer:sites') as any[]
  const afterReimport = upsertSites(existing, again)
  check('同订阅重复导入幂等（无副本）', afterReimport.length === 1 && existing.length === 1, afterReimport.length)

  // ---------- ⑤ resolve-play：集数解析 + 直链命中链 ----------
  async function resolvePlay(siteId: string, videoId: string, episodeIndex?: number) {
    return await new Promise<any>((resolve, reject) => {
      if (!listener) throw new Error('listener 未注册')
      listener({ type: 'resolve-play', siteId, videoId, episodeIndex }, {}, resolve)
      setTimeout(() => reject(new Error('resolve-play 15s 超时')), 15000)
    })
  }

  const siteId = mapped[0]!.id
  const rp1 = await resolvePlay(siteId, '101', 1)
  check('resolve-play 回复 ok', rp1?.ok === true && rp1?.kind === 'resolve-play')
  check('复合串拆出 2 集', rp1?.episodes?.length === 2, rp1?.episodes?.map((e: any) => e.name))
  check('episodeIndex=1 命中第 2 集（带 sign 直链）', rp1?.url === 'https://cdn.example.com/s2/index.m3u8?sign=x', rp1?.url)
  check('currentIndex 回传', rp1?.currentIndex === 1)
  check('直链命中 resolvedVia=direct', rp1?.resolvedVia === 'direct')

  const rp2 = await resolvePlay(siteId, '101')
  check('缺省 episodeIndex 走第 1 集', rp2?.currentIndex === 0 && rp2?.url === 'https://cdn.example.com/s1/index.m3u8')

  const rp3 = await resolvePlay(siteId, '101', 99)
  check('越界集号钳到最后一集', rp3?.ok === true && rp3?.currentIndex === 1)

  const rp4 = await resolvePlay('site_不存在', '101')
  check('源不存在如实报错', rp4?.ok === false && /源不存在/.test(rp4?.error || ''), rp4?.error)

  const rp5 = await resolvePlay(siteId, '404')
  check('视频不存在如实报错', rp5?.ok === false, rp5?.error)

  // ---------- ⑥ takeover Port：自动选优全链（构建产物，episode 集号对齐端到端） ----------
  function runTakeover(req: { keyword: string, episode?: number }): Promise<any[]> {
    return new Promise((resolve, reject) => {
      const onConnect = (globalThis as any).__zpOnConnect as ((port: any) => void) | undefined
      if (!onConnect) {
        reject(new Error('onConnect 未注册'))
        return
      }
      const sent: any[] = []
      let reqListener: ((m: unknown) => void) | undefined
      const port: any = {
        name: 'takeover',
        onMessage: { addListener: (fn: (m: unknown) => void) => { reqListener = fn } },
        postMessage: (m: unknown) => {
          sent.push(m)
          if ((m as any).type === 'done') resolve(sent)
        },
        disconnect: () => {},
      }
      onConnect(port)
      if (!reqListener) {
        reject(new Error('SW 未在 port 上注册 onMessage'))
        return
      }
      reqListener(req)
      setTimeout(() => reject(new Error('takeover 15s 超时')), 15000)
    })
  }

  const tk = await runTakeover({ keyword: '测试', episode: 2 })
  const tkDone = tk.find((m: any) => m.type === 'done') as any
  check('takeover 自动选优 done ok', tkDone?.ok === true)
  check('episode=2 集号对齐到第 2 集（带 sign 直链）', tkDone?.url === 'https://cdn.example.com/s2/index.m3u8?sign=x', tkDone?.url)
  check('chosen 回传候选信息', tkDone?.chosen?.siteId === siteId)
  check('换源候选列表带回（带分数）', Array.isArray(tkDone?.candidates) && tkDone.candidates.length >= 1 && tkDone.candidates[0].score > 0)
  check('进度事件流式回传', tk.some((m: any) => m.type === 'progress' && m.tried === 1))

  const tkFail = await runTakeover({ keyword: '不存在的片名xyz' })
  const tkFailDone = tkFail.find((m: any) => m.type === 'done') as any
  check('无命中 takeover 如实失败', tkFailDone?.ok === false)
}
catch (err) {
  failures.push(`异常退出：${err instanceof Error ? err.stack || err.message : String(err)}`)
}
finally {
  server.close()
}

console.log(failures.length ? `\n✗ 冒烟失败 ${failures.length} 项：${failures.join('；')}` : '\n✓ 全部冒烟断言通过')
process.exit(failures.length ? 1 : 0)
