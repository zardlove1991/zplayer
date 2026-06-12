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

    const resp = await fetchJSON<QuarkRankResponse>(`${QUARK_API}?${qs}`, {
      method: 'GET',
      timeout: 15000,
      headers: {
        Referer: 'https://vt.quark.cn/',
      },
    })

    if (resp.status !== 0 || !resp.data?.item?.novel_list?.novel_item) {
      throw new Error(`夸克榜单拉取失败：${resp.msg || resp.code || '未知错误'}`)
    }

    return resp.data.item.novel_list.novel_item.slice(0, topN).map(toRankEntry)
  }
}
