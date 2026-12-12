// apps/cli/src/commands/search.ts
// zplayer search：按片名跨源找片（表格 / JSON 双输出，沿用 probe 的 --json / --table 口径）。
import { createAdapter, crossSourceSearch, scoreVideoMatch } from '@zplayer/shared/cli-kit'
import { resolveSiteList } from '../core/site-list'
import { groupTitles } from '../core/title-groups'
import type { CliIo } from './probe'

interface SearchArgs {
  keyword: string
  limit: string
  json: boolean
  table: boolean
  timeout: string
}

export function registerSearchCommand(program: { command: (s: string) => any }, io: CliIo): void {
  program.command('search <keyword>')
    .description('按片名跨源找片（自动用桌面端在线片单 / 本机缓存 / CLI 订阅）')
    .option('--limit <n>', '最多返回几部片（默认 10）', '10')
    .option('--json', 'JSON 输出', false)
    .option('--table', '表格输出（默认）', false)
    .option('--timeout <ms>', '找片时间预算（默认 20000ms）', '20000')
    .action(async (keyword: string, opts: SearchArgs) => {
      const limit = Math.min(Math.max(Number.parseInt(opts.limit, 10) || 10, 1), 30)
      const timeoutMs = Math.min(Math.max(Number.parseInt(opts.timeout, 10) || 20_000, 1000), 25_000)
      const list = await resolveSiteList({ timeoutMs })
      const byId = new Map(list.sites.map(s => [s.id, s]))
      const hits = list.sites.length
        ? await crossSourceSearch(keyword, { perSourceTimeoutMs: Math.min(timeoutMs, 10_000) }, {
          sites: list.sites,
          getAdapter: (id) => {
            const site = byId.get(id)
            if (!site) return null
            try { return createAdapter(site) }
            catch { return null }
          },
        })
        : []
      const groups = groupTitles(hits, h => scoreVideoMatch(keyword, h.video)).slice(0, limit)
      const payload = {
        listOrigin: list.origin,
        listFetchedAt: list.fetchedAt,
        coverage: { sources: list.sites.length, skipped: list.skipped },
        titles: groups,
      }
      if (opts.json) {
        io.stdout(`${JSON.stringify(payload, null, 2)}\n`)
        return
      }
      if (!groups.length) {
        io.stdout(`没有找到「${keyword}」；片单来源：${list.origin}，源数：${list.sites.length}\n`)
        return
      }
      io.stdout(`片单：${list.origin}（${list.sites.length} 源）\n`)
      io.stdout(`${'句柄'.padEnd(8)}${'片名'.padEnd(24)}${'年份'.padEnd(7)}${'源'.padEnd(4)}最佳分\n`)
      for (const g of groups) {
        io.stdout(`${g.handle.padEnd(8)}${g.name.slice(0, 22).padEnd(24)}${(g.year || '-').padEnd(7)}${String(g.sources.length).padEnd(4)}${g.sources[0]?.score ?? 0}\n`)
      }
    })
}
