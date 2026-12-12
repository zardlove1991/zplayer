// apps/cli/src/core/title-groups.ts
// 同名合并（Task 8，纯函数）：把跨源搜索到的同一部片按「片名归一 + 季 + 年份」并成一条，
// 源挂在其下。句柄（t1 / t1s1）在这里分配，进程内解析由 core/handles.ts 负责。
//
// 出参只有片名 / 年份 / 备注 / 来源名，不含播放地址——播放地址留在播放器与桌面端内部。

import { normalizeTitle, type CrossSearchHit } from '@zplayer/shared/cli-kit'

/** 常见繁体字形 → 简体（只覆盖片名高频字；不做全量 OpenCC，避免把 1.2MB 词典打进 CLI）。 */
const TRAD_TO_SIMP: Record<string, string> = {
  餘: '余', 後: '后', 裡: '里', 裏: '里', 與: '与', 為: '为', 愛: '爱', 國: '国', 學: '学',
  電: '电', 視: '视', 劇: '剧', 場: '场', 導: '导', 覺: '觉', 點: '点', 聲: '声', 畫: '画',
  無: '无', 風: '风', 雲: '云', 龍: '龙', 劍: '剑', 俠: '侠', 兒: '儿', 萬: '万', 數: '数',
  戰: '战', 爭: '争', 時: '时', 間: '间', 開: '开', 關: '关', 動: '动', 亞: '亚',
  環: '环', 際: '际', 線: '线', 級: '级', 紀: '纪',
  們: '们', 個: '个', 這: '这', 說: '说', 話: '话', 書: '书', 馬: '马', 鳥: '鸟',
  魚: '鱼', 車: '车', 東: '东', 塵: '尘', 優: '优', 麗: '丽', 慶: '庆', 歲: '岁', 護: '护',
}

/** 全角→半角（NFKC）+ 常见繁体→简体，再交给 shared 的 normalizeTitle 剥噪声提季。 */
export function normalizeForGroup(raw: string): { key: string, title: string, season: number } {
  const half = (raw ?? '').normalize('NFKC')
  let simp = ''
  for (const ch of half) simp += TRAD_TO_SIMP[ch] ?? ch
  const n = normalizeTitle(simp)
  return { key: `${n.id}|${n.title}`, title: n.title, season: n.season }
}

export interface GroupSource {
  /** 来源句柄：t<组号>s<源号> */
  handle: string
  siteId: string
  siteName: string
  videoId: string
  /** 更新进度备注（adapter 只填 last，不填 note） */
  remarks: string
  score: number
}

export interface TitleGroup {
  /** 片句柄：t1 / t2 ...，供后续工具引用 */
  handle: string
  name: string
  year: string
  season: number
  sources: GroupSource[]
}

/**
 * 同名合并。入参是跨源搜索的原始命中（含每个源的片对象），出参按分数降序排组、组内源按分数降序。
 * 年份不同视为不同组；缺年份的源与同片名同季、无年份的组归并。
 */
export function groupTitles(hits: CrossSearchHit[], scoreOf: (hit: CrossSearchHit) => number): TitleGroup[] {
  const groups: Array<{ norm: ReturnType<typeof normalizeForGroup>, year: string, name: string, sources: Array<Omit<GroupSource, 'handle'>> }> = []

  for (const hit of hits) {
    const v = hit?.video
    if (!v?.name) continue
    const norm = normalizeForGroup(v.name)
    if (!norm.title) continue
    const year = typeof v.year === 'string' ? v.year.trim() : ''
    const group = groups.find(g => g.norm.key === norm.key && g.year === year)
    const source = {
      siteId: hit.sourceId,
      siteName: hit.source,
      videoId: String(v.id ?? ''),
      remarks: String((v as { last?: string }).last ?? (v as { note?: string }).note ?? ''),
      score: scoreOf(hit),
    }
    if (group) {
      group.sources.push(source)
      // 展示名取组内第一个非空片名（繁简原样保留，不强行替换）
    }
    else {
      groups.push({ norm, year, name: v.name, sources: [source] })
    }
  }

  for (const g of groups) g.sources.sort((a, b) => b.score - a.score)
  groups.sort((a, b) => {
    const aTop = a.sources[0]?.score ?? 0
    const bTop = b.sources[0]?.score ?? 0
    return bTop - aTop
  })

  return groups.map((g, i) => {
    const handle = `t${i + 1}`
    return {
      handle,
      name: g.name,
      year: g.year,
      season: g.norm.season,
      sources: g.sources.map((s, j) => ({ ...s, handle: `${handle}s${j + 1}` })),
    }
  })
}
