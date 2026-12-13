// apps/cli/src/core/novel-find.ts
// 找书（第 7 步 CLI 兜底）：没有桌面端时用本机导入的小说规则书源搜索。
// 引擎与适配器工厂全部 import @zplayer/shared/cli-kit 的纯模块，不复制 shared 口径。
// 出参只回元数据：无书籍 URL、无章节正文、无规则全文 / cookies。

import {
  createNovelAdapters,
  runNovelSearch,
  type INovelAdapter,
  type NovelSourceRule,
} from '@zplayer/shared/cli-kit'
import { readNovelRules } from '../config/store'
import { safeString } from './safe-output'

export interface NovelSearchOpts {
  limit?: number
  /** 单源超时（毫秒） */
  timeoutMs?: number
  /** 测试注入的规则清单；生产恒读本机配置，不由模型控制 */
  rules?: NovelSourceRule[]
  /** 测试注入的适配器清单（优先级高于 rules） */
  adapters?: INovelAdapter[]
}

/** MCP / CLI 出参形状：刻意不含 url / latestChapterUrl / 正文 / 凭据。 */
export interface FoundBook {
  title: string
  author: string
  site: string
  bookId: string
  sourceCount: number
  status: string | null
  latestChapter: string | null
}

export interface NovelSearchPayload {
  books: FoundBook[]
  total: number
  coverage: { sources: number, answered: number, failed: number, skipped: number }
  timedOut: boolean
}

/** 显式规则清单 + 超时 + 出参收口：只回元数据，不回 url / 正文 / 规则。 */
export async function searchNovel(keyword: string, opts: NovelSearchOpts = {}): Promise<NovelSearchPayload> {
  const rules = opts.rules ?? readNovelRules()
  const adapters = opts.adapters ?? createNovelAdapters(rules)
  const run = await runNovelSearch(keyword, adapters, { timeoutMs: opts.timeoutMs })
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50)
  // 每一列都过 safeString：bookId 在规则源里可能是带 token 的完整 URL，
  // 不能把查询串凭据带进出参（MCP 工具层还会 redactDeep，这里是第一道）。
  const books: FoundBook[] = run.results.slice(0, limit).map(r => ({
    title: safeString(r.title),
    author: safeString(r.author),
    site: safeString(r.preferredSite),
    bookId: safeString(r.primary.bookId),
    sourceCount: r.sourceCount,
    status: r.status ? safeString(r.status) : null,
    latestChapter: r.latestChapter ? safeString(r.latestChapter) : null,
  }))
  const answered = run.outcomes.filter(o => o.ok).length
  const skipped = run.outcomes.filter(o => o.skipped).length
  return {
    books,
    total: run.results.length,
    coverage: {
      sources: adapters.length,
      answered,
      failed: run.outcomes.length - answered - skipped,
      skipped,
    },
    timedOut: false,
  }
}
