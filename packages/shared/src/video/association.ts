/**
 * 搜索联想数据源 (移植自 zyfun association.ts, 改用 shared 注入的 http())。
 *
 * 包含 2 个稳定源: 豆瓣 / 爱奇艺。
 * 输入关键词, 返回联想词条列表。
 */
import { http } from '../core'

export interface AssociationItem {
  keyword: string
  pic?: string
  remarks?: string
}

/** 豆瓣搜索联想 */
async function douban(kw: string): Promise<AssociationItem[]> {
  if (!kw?.trim()) return []
  try {
    const resp = await http<any>({
      url: 'https://www.douban.com/j/search_suggest',
      method: 'GET',
      params: { debug: true, q: kw },
    })
    const rawList = resp.data?.cards
    if (!Array.isArray(rawList)) return []
    return rawList.map((item: any) => ({
      keyword: item.title || '',
      pic: item.cover_url || '',
      remarks: item.card_subtitle || '',
    })).filter((item: AssociationItem) => item.keyword)
  } catch {
    return []
  }
}

/** 爱奇艺搜索联想 */
async function iqiyi(kw: string): Promise<AssociationItem[]> {
  if (!kw?.trim()) return []
  try {
    const resp = await http<any>({
      url: 'https://suggest.video.iqiyi.com/',
      method: 'GET',
      headers: { referer: 'https://so.iqiyi.com/' },
      params: { if: 'mobile', key: kw },
    })
    if (resp.data?.code !== 'A00000') return []
    const rawList = resp.data?.data
    if (!Array.isArray(rawList)) return []
    return rawList.map((item: any) => ({
      keyword: item.name || '',
      pic: item.picture_url || '',
      remarks: item.presentation_element?.show_reason || '',
    })).filter((item: AssociationItem) => item.keyword)
  } catch {
    return []
  }
}

export type AssociationSource = 'douban' | 'iqiyi'

export const associationAdapters: Record<AssociationSource, (kw: string) => Promise<AssociationItem[]>> = {
  douban,
  iqiyi,
}

/**
 * 并发拉取搜索联想, 合并去重后返回。
 * 用法: const suggestions = await fetchAssociations('庆余年')
 */
export async function fetchAssociations(kw: string): Promise<AssociationItem[]> {
  const [d, i] = await Promise.all([douban(kw), iqiyi(kw)])
  const seen = new Set<string>()
  const merged: AssociationItem[] = []
  for (const item of [...d, ...i]) {
    if (item.keyword && !seen.has(item.keyword)) {
      seen.add(item.keyword)
      merged.push(item)
    }
  }
  return merged
}
