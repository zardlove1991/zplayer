/**
 * 书籍跨页交接（keyed handoff）—— 搜索/榜单/分类/作者页跳详情前，把整本书对象
 * （元数据 + 跨源候选 sources）交给详情页：换源列表零延迟上屏、换源兜底优先试
 * 已知 bookId，避免一进详情就全源重搜。
 *
 * 设计（2026-10 收编）：
 *   - 键 = novelMergeKey(title, author)（归一化合并键，与聚合搜索分组同一算法），
 *     取代旧实现「单槽全局变量 + title/author 字符串全等」与移动端
 *     「__novel_rank_entry__ storage 单槽」两条互不相通的通道——后者曾导致
 *     移动搜索页漏接（搜索→详情换源列表静默隐藏）和陈旧槽位误带（榜单数据
 *     被下一次无关的详情打开消费）。
 *   - 内存 Map、零平台依赖（无 Pinia / storage / uni），进程生命周期即会话生命周期。
 *   - peek 不清除（详情页可反复进、lookupBook 兜底可重复读）；take 读后即清
 *     （移动端消费型语义，等价旧 storage 读后 remove）。
 *   - 覆盖写入：同一本书重复交接以最新为准；不同书互不覆盖（单槽时代每次
 *     set 都冲掉上一本，keyed 之后同书多入口反而更稳）。
 */
import { novelMergeKey } from '../adapters/match'
import type { NovelSearchResult } from '../adapters/types'

/** 交接输入：调用方把整本书对象传进来（RankBook / CategoryBook / MergedSearchResult 均结构兼容） */
export interface BookHandoffInput {
  title?: string
  author?: string
  /** 跨源候选（各源自带 site+bookId）；写入时过滤掉缺 site / bookId 的无效条目 */
  sources?: NovelSearchResult[]
  /** 以下透传元数据：移动端详情页渐进展示用（桌面端只消费 sources） */
  coverUrl?: string
  description?: string
  category?: string
  status?: string
  score?: string
  tags?: string[]
}

/** 交接条目：整本书对象 + 过滤后的有效 sources */
export interface BookHandoffEntry extends BookHandoffInput {
  title: string
  author: string
  sources: NovelSearchResult[]
}

const HANDOFF_MAX = 50

const _handoffs = new Map<string, BookHandoffEntry>()

/**
 * 榜单/分类/搜索/作者页跳详情前调用：交接整本书对象（覆盖同 key 上一次交接）。
 * sources 中缺 site 或 bookId 的无效条目在写入时过滤（换源兜底需要真实 bookId）。
 */
export function setBookHandoff(book: BookHandoffInput): void {
  if (!book) return
  const title = book.title || ''
  const author = book.author || ''
  const sources = (book.sources ?? []).filter(s => s?.site && s.bookId)
  _handoffs.set(novelMergeKey(title, author), { ...book, title, author, sources })
  // FIFO 淘汰：会话级防无限增长（对齐 probeAuthorWorks memo 的容量约定）
  while (_handoffs.size > HANDOFF_MAX) {
    const oldest = _handoffs.keys().next().value
    if (oldest === undefined) break
    _handoffs.delete(oldest)
  }
}

/**
 * 详情页/兜底读取（非破坏性，可重复读）：key 必须来自 novelMergeKey(title, author)。
 * 无交接或键不匹配返回 null。
 */
export function peekBookHandoff(key: string): BookHandoffEntry | null {
  return _handoffs.get(key) ?? null
}

/** 消费型读取：返回条目并立即清除（移动端详情页 onLoad 用，读后即删语义） */
export function takeBookHandoff(key: string): BookHandoffEntry | null {
  const entry = _handoffs.get(key)
  if (entry) _handoffs.delete(key)
  return entry ?? null
}
