// packages/shared/src/video/utils/title-normalize.ts
// 片名归一化：剥 CMS 噪声（集数/画质/配音/方括号），提取季号，输出 store key。
// 「进击的巨人 第二季」→ { title: '进击的巨人', season: 2, id: '进击的巨人|s2' }
// 季提取不到（独立标题续作如「Final Season」）按 s1 处理，跨季污染由 malId 保险丝兜底（spec §4.2）。

export interface NormalizedTitle {
  /** 去噪后的主标题（折叠空白、小写） */
  title: string
  /** 季号，默认 1 */
  season: number
  /** store key：`title|sN` */
  id: string
}

const CN_DIGITS: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

/** 解析 1~99 中文数字（十一 → 11，二十三 → 23）。 */
function parseCnNumber(s: string): number | null {
  if (s === '十') return 10
  const m = s.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/)
  if (m) return (m[1] ? CN_DIGITS[m[1]] : 1) * 10 + (m[2] ? CN_DIGITS[m[2]] : 0)
  if (/^[一二三四五六七八九]$/.test(s)) return CN_DIGITS[s]
  return null
}

export function normalizeTitle(raw: string): NormalizedTitle {
  let s = (raw ?? '').trim()
  let season = 1

  // 季号提取（在剥离之前，从原始标题提取）
  const mArabic = s.match(/第\s*(\d{1,2})\s*季/)
  const mCn = s.match(/第\s*([一二三四五六七八九十]{1,3})\s*季/)
  const mEn = s.match(/Season\s*(\d{1,2})/i)
  if (mArabic) season = Number(mArabic[1])
  else if (mCn) season = parseCnNumber(mCn[1]) ?? 1
  else if (mEn) season = Number(mEn[1])

  // 集数：第1集 / 12话全 / 更新至10集 / Episode 1 / S01E01
  s = s.replace(/第\s*\d+\s*集/g, '')
  s = s.replace(/\d+\s*话\s*全?/g, '')
  s = s.replace(/更新至\s*\d+\s*集/g, '')
  s = s.replace(/Episode\s*\d+/gi, '')
  s = s.replace(/S\d{1,2}E\d{1,2}/gi, '')
  // 季片段删除（提取完成后）
  s = s.replace(/第\s*\d{1,2}\s*季/g, '')
  s = s.replace(/第\s*[一二三四五六七八九十]{1,3}\s*季/g, '')
  s = s.replace(/Season\s*\d{1,2}/gi, '')
  // 画质/配音/介质后缀（方括号包裹的）
  s = s.replace(/[\[【](?:国语|粤语|日语|中英双字|中字|高清|标清|1080P|720P|蓝光|WEB-DL|HDRip)[\]】]/gi, '')
  // 画质/配音/介质后缀。中文噪声词常与主标题连写（「名侦探柯南国语」），不能要求
  // 空格边界（与 tmdb.ts cleanTmdbKeyword 同策略）；英文词仍用 \b 防误伤。
  s = s.replace(/(?:国语|粤语|日语|中英双字|中字|高清|标清|蓝光)/gi, '')
  s = s.replace(/\b(?:1080P|720P|WEB-DL|HDRip)\b/gi, '')
  // 括号内容（保留最外层主标题）
  s = s.replace(/[（(][^）)]*[）)]/g, '')
  s = s.replace(/[\[【][^\]】]*[\]】]/g, '')
  // 折叠空白 + 小写
  s = s.replace(/\s+/g, ' ').trim().toLowerCase()

  return { title: s, season, id: s ? `${s}|s${season}` : '' }
}
