// WebDAV 目录的排序与剧集聚合。
// 排序：文件夹在前，文件按自然序（剑来02 < 剑来10，不能用字典序）。
// 聚合：同目录里片名相同的视频合并成一张剧卡——NAS 上「剑来01~12」平铺成 12 张
// 几乎无法扫视，合并后是一张卡 + 集数角标，点开再选集。
import { extractEpisodeInfo, parseMediaName } from './dav-media'
import type { WebDAVDirEntry } from './webdav'

/** 自然比较：数字段按数值比，其余按 localeCompare（剑来02 排在 剑来10 前面）。 */
export function naturalCompare(a: string, b: string): number {
  const ax: Array<string | number> = []
  const bx: Array<string | number> = []
  a.replace(/(\d+)|(\D+)/g, (_m, d: string | undefined, s: string | undefined) => {
    ax.push(d !== undefined ? Number(d) : (s || ''))
    return ''
  })
  b.replace(/(\d+)|(\D+)/g, (_m, d: string | undefined, s: string | undefined) => {
    bx.push(d !== undefined ? Number(d) : (s || ''))
    return ''
  })
  while (ax.length && bx.length) {
    const x = ax.shift()!
    const y = bx.shift()!
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x - y
      continue
    }
    const cmp = String(x).localeCompare(String(y), 'zh-Hans-CN', { numeric: true })
    if (cmp !== 0) return cmp
  }
  return ax.length - bx.length
}

/** 目录条目排序：文件夹在前，文件在后，各自自然序。 */
export function sortDavEntries(entries: WebDAVDirEntry[]): WebDAVDirEntry[] {
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return naturalCompare(a.name, b.name)
  })
}

export interface DavSeries {
  /** 聚合键（归一后的片名） */
  key: string
  /** 解析出的片名（聚合键的可读形式） */
  title: string
  year?: string
  /** 代表文件（取图用：封面/首帧都从它来） */
  cover: WebDAVDirEntry
  /** 组内文件：按集号升序，无集号的排在后面 */
  files: WebDAVDirEntry[]
  /** 集数（组内文件数） */
  episodeCount: number
  /** 整组文件总大小 */
  totalSize: number
  /** 多文件才是剧集卡；单文件仍展示原文件名，避免刮错标题误导 */
  isSeries: boolean
}

/** 聚合键：片名去掉空白与标点后小写（「剑 来」与「剑来」归一组）。 */
function groupKeyOf(title: string): string {
  return title.replace(/[\s\-_.\[\]【】()（）:：,，.。!！?？'"“”]+/g, '').toLowerCase()
}

/**
 * 组内排序：先季后集（S01E10 在 S02E01 前面），没有集号的按自然序排在后面。
 * 只比集号会把跨季文件排成 E01(S02) → E02(S01) 这种反过来。
 */
function compareSeriesFiles(a: WebDAVDirEntry, b: WebDAVDirEntry): number {
  const ia = extractEpisodeInfo(a.name)
  const ib = extractEpisodeInfo(b.name)
  const ea = ia.episode
  const eb = ib.episode
  if (ea !== undefined && eb !== undefined) {
    const seasonDiff = (ia.season ?? 0) - (ib.season ?? 0)
    if (seasonDiff !== 0) return seasonDiff
    if (ea !== eb) return ea - eb
    return naturalCompare(a.name, b.name)
  }
  if (ea !== undefined) return -1
  if (eb !== undefined) return 1
  return naturalCompare(a.name, b.name)
}

/**
 * 把视频条目按片名聚合成剧集组。
 * 片名解析不出来的条目各自成组（不硬凑），避免不同片被并成一张卡。
 */
export function groupDavVideos(entries: WebDAVDirEntry[]): DavSeries[] {
  const groups = new Map<string, DavSeries>()
  for (const entry of entries) {
    const parsed = parseMediaName(entry.name)
    const key = groupKeyOf(parsed.title)
    const existing = groups.get(key)
    if (existing) {
      existing.files.push(entry)
      continue
    }
    const group: DavSeries = {
      key,
      title: parsed.title,
      cover: entry,
      files: [entry],
      episodeCount: 1,
      totalSize: entry.size || 0,
      isSeries: false,
    }
    if (parsed.year) group.year = parsed.year
    groups.set(key, group)
  }
  const list = [...groups.values()]
  for (const group of list) {
    group.files.sort(compareSeriesFiles)
    group.episodeCount = group.files.length
    group.totalSize = group.files.reduce((sum, f) => sum + (f.size || 0), 0)
    group.cover = group.files[0]
    group.isSeries = group.files.length > 1
  }
  // 组之间按首文件名自然序（保持与目录列表一致的阅读顺序）
  list.sort((a, b) => naturalCompare(a.files[0]?.name || '', b.files[0]?.name || ''))
  return list
}
