/**
 * 热搜榜数据源 (移植自 zyfun hot.ts, 改用 shared 注入的 http())。
 *
 * 目前包含 3 个最稳定的源: 百度 / 豆瓣 / 夸克。
 * 每个源返回统一的 HotSearchItem[]，调用方可全部并发拉取后合并展示。
 */
import { http } from '../core'

export interface HotSearchItem {
  id: string
  name: string
  pic?: string
  remarks?: string
  score?: number
  /** 原始热度分（如夸克 hot_score），与 score（评分/热度归一值）区分，UI 可选展示。 */
  hot?: number
}

export interface HotSearchOptions {
  /** 1:电影 2:电视剧 3:综艺 */
  type?: number
  pageSize?: number
  page?: number
}

/** 百度影视排行榜 */
async function baidu(opts: HotSearchOptions = {}): Promise<HotSearchItem[]> {
  let { type = 1, pageSize = 20, page = 1 } = opts
  if (![1, 2].includes(type)) type = 1
  const TYPE_MAP: Record<number, string> = { 1: '电影', 2: '电视剧' }
  try {
    const resp = await http<any>({
      url: 'https://opendata.baidu.com/api.php',
      method: 'GET',
      params: {
        resource_id: 51274,
        ks_from: 'aladdin',
        new_need_di: 1,
        from_mid: 1,
        sort_type: 1,
        query: `${TYPE_MAP[type]}排行榜`,
        tn: 'wisexmlnew',
        dsp: 'iphone',
        format: 'json',
        ie: 'utf-8',
        oe: 'utf-8',
        sort_key: 1,
        stat0: TYPE_MAP[type],
        stat1: '全部',
        stat2: '全部',
        stat3: '全部',
        rn: pageSize,
        pn: (page - 1) * pageSize,
        trigger_srcid: 51251,
      },
    })
    if (resp.data?.ResultCode !== 0) return []
    const rawList = resp.data?.Result?.[0]?.DisplayData?.resultData?.tplData?.result?.result
    if (!Array.isArray(rawList)) return []
    return rawList.map((item: any) => ({
      id: item.urlsign || String(item.ename || ''),
      name: item.ename || '',
      remarks: item.additional || '',
      pic: item.img || '',
      score: Number(item?.douBanInfo?.score) || 0,
    })).sort((a, b) => (b.score || 0) - (a.score || 0))
  } catch {
    return []
  }
}

/** 豆瓣热映/热播 */
async function douban(opts: HotSearchOptions = {}): Promise<HotSearchItem[]> {
  let { type = 1, pageSize = 20, page = 1 } = opts
  if (![1, 2, 3].includes(type)) type = 1
  const TYPE_MAP: Record<number, string> = {
    1: 'movie_showing',
    2: 'tv_hot',
    3: 'tv_variety_show',
  }
  try {
    const resp = await http<any>({
      url: `https://m.douban.com/rexxar/api/v2/subject_collection/${TYPE_MAP[type]}/items`,
      method: 'GET',
      headers: { Referer: 'https://movie.douban.com' },
      params: { start: (page - 1) * pageSize, count: pageSize },
    })
    const rawList = resp.data?.subject_collection_items
    if (!Array.isArray(rawList)) return []
    return rawList.map((item: any) => ({
      id: String(item.id || ''),
      name: item.title || '',
      remarks: item.card_subtitle || '',
      pic: item.type === 'tv' ? (item.pic?.large || item.pic?.normal || '') : (item.cover?.url || ''),
      // 评分只取 rating.value(10 分制);rating.count 是评分人数,当分数用会让
      // 豆瓣榜按人数而非评分排序(2026-09 审计 2.3.4)
      score: Number(item.rating?.value || 0) || 0,
    })).sort((a, b) => (b.score || 0) - (a.score || 0))
  } catch {
    return []
  }
}

/** 夸克影视热搜 */
async function quark(opts: HotSearchOptions = {}): Promise<HotSearchItem[]> {
  let { type = 1, pageSize = 20, page = 1 } = opts
  if (![1, 2, 3].includes(type)) type = 1
  const TYPE_MAP: Record<number, string> = { 1: '电影', 2: '电视剧', 3: '综艺' }
  try {
    const resp = await http<any>({
      url: 'https://quark.sm.cn/api/rest',
      method: 'GET',
      params: {
        method: 'yingshi_list.getData',
        q: 'default',
        hit: pageSize,
        fi_channel: TYPE_MAP[type],
        vendor: 100002,
        belong: 'other',
        start: page,
        fi_rank_type: '最新',
        fi_cate: '全部',
        fi_area: '全部',
        fi_year: '全部',
        second_tag: true,
        _: String(Date.now()),
      },
    })
    const rawList = resp.data?.item
    if (!Array.isArray(rawList)) return []
    return rawList.map((item: any) => ({
      id: String(item.title || ''),
      name: item.title || '',
      remarks: item.episode_count || '',
      pic: item.src || '',
      score: Number(item.hot_score) || 0,
      hot: Number(item.hot_score) || 0,
    })).sort((a, b) => (b.score || 0) - (a.score || 0))
  } catch {
    return []
  }
}

export type HotSearchSource = 'baidu' | 'douban' | 'quark'

export const hotSearchAdapters: Record<HotSearchSource, (opts?: HotSearchOptions) => Promise<HotSearchItem[]>> = {
  baidu,
  douban,
  quark,
}

/**
 * 并发拉取所有热搜源，返回合并后的列表。
 * 用法: const items = await fetchHotSearch({ type: 1 })
 */
export async function fetchHotSearch(opts?: HotSearchOptions): Promise<HotSearchItem[]> {
  const [b, d, q] = await Promise.all([
    baidu(opts),
    douban(opts),
    quark(opts),
  ])
  // 合并去重 (按 name)
  const seen = new Set<string>()
  const merged: HotSearchItem[] = []
  for (const item of [...b, ...d, ...q]) {
    if (item.name && !seen.has(item.name)) {
      seen.add(item.name)
      merged.push(item)
    }
  }
  return merged
}
