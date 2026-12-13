// apps/cli/src/core/comic-find.ts
// 找漫画（第 8 步 CLI 兜底）：内置站（拷贝漫画 + 热辣镜像）+ 本机导入的规则漫画源。
// 引擎与适配器工厂全部 import @zplayer/shared/cli-kit 的纯模块，不复制 shared 口径。
// 出参只回元数据：无书籍 URL / 图片页 URL / 正文 / 规则全文 / cookies。

import {
  createComicAdapters,
  runComicSearch,
  type IComicAdapter,
  type ComicSourceRule,
} from '@zplayer/shared/cli-kit'
import { readComicRules } from '../config/store'
import { safeString } from './safe-output'

export interface ComicSearchOpts {
  limit?: number
  /** 单源超时（毫秒） */
  timeoutMs?: number
  /** 测试注入的规则清单；生产恒读本机配置，不由模型控制 */
  rules?: ComicSourceRule[]
  /** 测试注入的适配器清单（优先级高于 rules） */
  adapters?: IComicAdapter[]
}

/** MCP / CLI 出参形状：刻意不含 sourceUrl / 图片 / 浏览地址 / 凭据。 */
export interface FoundComic {
  title: string
  author: string
  site: string
  bookId: string
  sourceCount: number
  lastChapter: string | null
}

export interface ComicSearchPayload {
  comics: FoundComic[]
  total: number
  coverage: { sources: number, answered: number, failed: number, skipped: number }
  timedOut: boolean
}

/** 显式规则清单 + 超时 + 出参收口：只回元数据，不回 URL / 图片 / 规则。 */
export async function searchComics(keyword: string, opts: ComicSearchOpts = {}): Promise<ComicSearchPayload> {
  const rules = opts.rules ?? readComicRules()
  const adapters = opts.adapters ?? createComicAdapters(rules)
  const run = await runComicSearch(keyword, adapters, { timeoutMs: opts.timeoutMs })
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50)
  // bookId 在规则源里可能是带查询串的完整 URL，过 safeString 是第一道
  // （MCP 工具层还会 redactDeep）；coverUrl / sourceUrl 刻意不进出参。
  const comics: FoundComic[] = run.results.slice(0, limit).map(r => ({
    title: safeString(r.title),
    author: safeString(r.author),
    site: safeString(r.primary.site),
    bookId: safeString(r.primary.bookId),
    sourceCount: r.sourceCount,
    lastChapter: r.lastChapter ? safeString(r.lastChapter) : null,
  }))
  const answered = run.outcomes.filter(o => o.ok).length
  const skipped = run.outcomes.filter(o => o.skipped).length
  return {
    comics,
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
