/**
 * 作者页作品真实可访问性实测：聚合搜索作者名 → 按作者过滤 → 逐本 getNovelBookDetail。
 * node fetch shim 注入 setPlatformHttp（GET/表单 POST），非浏览器环境最小实现。
 */
import { setPlatformHttp } from '../packages/shared/src/core/http.ts'
import { aggregatedSearch, getNovelBookDetail, lookupBook, authorNameMatches } from '../packages/shared/src/novel/index.ts'
import type { HttpRequestOptions, HttpResponse } from '../packages/shared/src/core/types.ts'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

setPlatformHttp({
  client: {
    async request<T>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), options.timeout || 15000)
      let body: string | undefined
      const headers = { 'User-Agent': UA, ...(options.headers || {}) }
      if (options.data !== undefined && options.data !== null) {
        if (typeof options.data === 'string') body = options.data
        else if (String(headers['Content-Type'] || headers['content-type'] || '').includes('urlencoded'))
          body = new URLSearchParams(options.data as Record<string, string>).toString()
        else body = JSON.stringify(options.data)
      }
      try {
        const res = await fetch(options.url, { method: options.method || 'GET', headers, body, signal: ctrl.signal, redirect: 'follow' })
        const text = await res.text()
        return { data: text as unknown as T, statusCode: res.status, headers: Object.fromEntries(res.headers.entries()) }
      }
      finally { clearTimeout(timer) }
    },
  },
  proxyUrl: u => u,
  proxyResourceUrl: u => u,
} as any)

const AUTHOR = process.argv[2] || '唐家三少'

// 灌入插件仓库的真实规则源（node 无持久化 store，手动建 Pinia + seed customRules）。
// 插件仓库是本机私有路径，缺失时降级为仅内置源（local），脚本仍可跑通基础链路。
const { createPinia, setActivePinia } = await import('pinia')
const { useNovelSourceStore } = await import('../packages/shared/src/novel/stores/novel-source.ts')
const { syncCustomRuleAdapters } = await import('../packages/shared/src/novel/adapters/factory.ts')
setActivePinia(createPinia())
const sourceStore = useNovelSourceStore()
try {
  const pluginRules = await import('../../zplayer-plugin/src/data/novel/rules/index.ts')
  sourceStore.customRules = [...(pluginRules as any).builtInRules] as any[]
}
catch {
  console.warn('（未找到 zplayer-plugin 仓库，仅用内置源测试；在本机仓库同级目录下运行可获得全量规则源）')
}
syncCustomRuleAdapters()
console.log(`已灌入规则源 ${sourceStore.customRules.length} 条`)

console.log(`\n===== 1) 聚合搜索「${AUTHOR}」=====`)
const { results, warnings } = await aggregatedSearch(AUTHOR)
const warnNames = Object.keys(warnings)
console.log(`合并组 ${results.length} 个；失败源 ${warnNames.length} 个${warnNames.length ? `（${warnNames.slice(0, 5).join('、')}）` : ''}`)

const works = results.filter(r => authorNameMatches(r.author, AUTHOR))
console.log(`作者匹配作品 ${works.length} 本；前 3 本标题/最新章（看清洗效果）：`)
for (const w of works.slice(0, 3)) console.log(`  《${w.title}》 最新章: ${w.latestChapter || '-'} [${w.preferredSite}, ${w.sourceCount} 源]`)

console.log(`\n===== 2) 逐本详情实测（preferredSite + bookId，10s 超时，并发 4）=====`)
const TOP = Math.min(works.length, 12)
async function probeOne(w: typeof works[number]) {
  const t0 = Date.now()
  try {
    const book = await Promise.race([
      getNovelBookDetail(w.preferredSite, w.primary.bookId),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('超时10s')), 10000)),
    ])
    return { w, ok: true, ms: Date.now() - t0, chapters: book.chapters.length }
  }
  catch (e: any) {
    return { w, ok: false, ms: Date.now() - t0, err: (e?.message || String(e)).slice(0, 60) }
  }
}
const list = works.slice(0, TOP)
const out: Array<Awaited<ReturnType<typeof probeOne>>> = []
const queue = [...list]
await Promise.all(Array.from({ length: 4 }, async () => {
  while (queue.length) out.push(await probeOne(queue.shift()!))
}))
out.sort((a, b) => works.indexOf(a.w) - works.indexOf(b.w))
let okCount = 0
for (const r of out) {
  if (r.ok) okCount++
  console.log(`  ${r.ok ? '✓' : '✗'} 《${r.w.title}》 @${r.w.preferredSite} ${r.ok ? `${r.chapters}章 ${r.ms}ms` : `FAIL ${r.err} (${r.ms}ms)`}`)
}
console.log(`\n直达成功率: ${okCount}/${TOP}`)

const failed = out.filter(r => !r.ok)
if (failed.length) {
  console.log(`\n===== 3) 失败作品的跨源兜底（lookupBook + hint，详情页同路径）=====`)
  for (const f of failed.slice(0, 4)) {
    try {
      const res = await Promise.race([
        lookupBook(f.w.preferredSite, f.w.primary.bookId, { title: f.w.title, author: f.w.author }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('超时25s')), 25000)),
      ])
      console.log(`  ${res.switched ? '↻' : '✓'} 《${f.w.title}》 → 兜底${res.switched ? `换源 ${res.resolvedSite}` : '原源重试成功'}，${res.book.chapters.length} 章`)
    }
    catch (e: any) {
      console.log(`  ✗ 《${f.w.title}》 兜底也失败: ${(e?.message || e).slice(0, 50)}`)
    }
  }
}
