/**
 * 夸克小说榜 adapter
 *
 * 数据源：https://biz.quark.cn/api/novel/novelNew/getRankList
 *
 * 能力：
 *   - rank: 拉取男女频 × 4 榜单（hot / new / finish / good）
 *
 * 不做的事（职责单一）：
 *   - 不做跨源解析（"夸克这本书能不能在笔趣阁读到"由 useNovelRanking 协调）
 *   - 不缓存（缓存由 composable 层负责）
 *   - 不限流（并发控制由 composable 层负责）
 */
import type { Gender, INovelAdapter, NovelCapabilities, RankEntry, RankKey, RankOptions } from '../types'
import { fetchJSON } from '../utils'

const QUARK_API = 'https://biz.quark.cn/api/novel/novelNew/getRankList'

/** 前端 RankKey → 夸克 req_type 映射 */
const RANK_TYPE_MAP: Record<string, string> = {
  hot: 'rank_hot',
  new: 'rank_new',
  finish: 'rank_finish',
  good: 'rank_good',
}

/** 夸克返回的单条原始数据 */
interface QuarkNovelItem {
  id: string
  title: string
  author: string
  type: string
  description: string
  status: string
  url: string
  icon: string
  mark_score: string
  tag: string
  hh_hot: string
}

interface QuarkRankResponse {
  status: number
  code: string
  msg: string
  data?: {
    item?: {
      novel_list?: {
        novel_item?: QuarkNovelItem[]
      }
    }
  }
}

/**
 * 把夸克原生 item 适配为通用 RankEntry
 */
function toRankEntry(it: QuarkNovelItem): RankEntry {
  return {
    id: it.id,
    title: it.title,
    author: it.author,
    coverUrl: it.icon || '',
    description: it.description,
    category: it.type,
    status: it.status,
    score: it.mark_score,
    tags: it.tag ? it.tag.split(/\s+/).filter(Boolean) : [],
    sourceUrl: it.url,
  }
}

export class QuarkRankAdapter implements INovelAdapter {
  readonly key = 'quarkrank'
  readonly name = '夸克小说榜'
  readonly capabilities: NovelCapabilities = {
    search: false,
    detail: false,
    read: false,
    rank: true,
    category: false,
  }

  async getRankings(opts: RankOptions): Promise<RankEntry[]> {
    const { gender, rank, topN = 30 } = opts
    const reqType = RANK_TYPE_MAP[rank] || RANK_TYPE_MAP.hot

    // 手拼 query string —— utils.fetchJSON 不支持 params
    const qs = [
      `chid=${Date.now()}`,
      `gender=${encodeURIComponent(gender)}`,
      `rank=${encodeURIComponent(reqType)}`,
      `cate=${encodeURIComponent('全部')}`,
    ].join('&')

    const url = `${QUARK_API}?${qs}`

    // 夸克 biz.quark.cn 有反爬/限流，偶发返回非 JSON（挑战页）或 status≠0。
    // 这类瞬态失败重试一次基本都能恢复，全链路此前无任何重试，单次抖动即整体失败。
    return withRetry(async () => {
      const resp = await fetchJSON<QuarkRankResponse>(url, {
        method: 'GET',
        timeout: 15000,
        headers: {
          Referer: 'https://vt.quark.cn/',
          // 夸克 biz.quark.cn 反爬看 UA，desktop 默认 UA (Electron Chromium) 偶发被拦；
          // mobile H5 走 vite proxy 同样需要这个 UA。带 Chrome 标识通过率更高。
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
        },
      })

      // 防御非 JSON 响应（反爬 HTML 页）：此时 resp 为字符串，按瞬态错误抛出以触发重试
      if (!resp || typeof resp !== 'object') {
        throw new Error('夸克返回非 JSON（疑似反爬挑战）')
      }

      if (resp.status !== 0 || !resp.data?.item?.novel_list?.novel_item) {
        throw new Error(`夸克榜单拉取失败：${resp.msg || resp.code || '未知错误'}`)
      }

      return resp.data.item.novel_list.novel_item.slice(0, topN).map(toRankEntry)
    })
  }
}

// ─── 重试工具 ───────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * 简单重试：对瞬态失败（网络抖动 / 反爬挑战 / 5xx）退避重试。
 * 非瞬态错误也会重试，但次数有限，最坏情况只是多等几次后抛出原始错误。
 */
async function withRetry<T>(fn: () => Promise<T>, retries = 2, baseDelay = 400): Promise<T> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn()
    }
    catch (e) {
      lastErr = e
      if (attempt < retries) await sleep(baseDelay * (attempt + 1))
    }
  }
  throw lastErr
}
