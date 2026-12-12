// packages/shared/src/video/utils/tmdb-keyword.ts
// TMDB 片名关键词清洗与归一化纯函数（从 video/tmdb.ts 搬出）。
// tmdb.ts 顶部 import { http, proxyUrl } from '../core' 是 cli-kit 门禁禁止的 barrel，
// 换源打分器（match-score.ts）只需要这两个纯函数，不能因此把 core barrel 拖进 CLI 模块图。
// 本文件零 import、零副作用，可直接进 cli-kit。

/** 归一化人名/片名：去括号、去空格和常见分隔符、小写。 */
export function tmdbNormName(raw: string): string {
  return raw
    .replace(/[（(].*?[)）]/g, '')
    .replace(/[\s·.:：\-—_/\\]/g, '')
    .toLowerCase()
}

/** CMS 片名常见噪声（全集/更新至X集/高清/国语等），搜索 TMDB 前剔除。 */
const TMDB_KEYWORD_NOISE = new RegExp(
  [
    '第\\s*(?:\\d+|[一二三四五六七八九十百零两]+)\\s*[季期部]',
    '第\\s*(?:\\d+|[一二三四五六七八九十百零两]+)\\s*集',
    '[全完]\\s*\\d+\\s*集',
    '\\d+\\s*集\\s*全',
    '更新\\s*(?:至|到|中)\\s*\\d+\\s*集',
    '全集',
    '完结',
    '高清',
    '超清',
    '蓝光',
    '抢先版',
    '抢先看',
    'TC版',
    'TS版',
    'HD版',
    '国语',
    '粤语',
    '中字',
    '中英双字',
    '双语',
    '无字',
    '内嵌中字',
    '\\b4K\\b',
    '\\b1080P?\\b',
    '\\b720P?\\b',
    '\\bHD\\b',
    '\\bBD\\b',
  ].join('|'),
  'gi',
)

/** 清理 CMS 片名噪声，返回可用于 TMDB 搜索的关键词。 */
export function cleanTmdbKeyword(raw: string): string {
  return (raw || '')
    .replace(TMDB_KEYWORD_NOISE, '')
    .replace(/\s+/g, ' ')
    .trim()
}
