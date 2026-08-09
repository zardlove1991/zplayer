/**
 * 简繁互转（内嵌 opencc-js 1.4.1 官方词典，零外部依赖、离线可用）
 *
 * 数据来源：opencc-js@1.4.1（MIT AND Apache-2.0，nk2028 Project）
 *   - cn2t.js：简体 → 繁体（含 s2t / s2tw / s2twp / s2hk 等预设）
 *   - t2cn.js：繁体 → 简体（含 t2s / tw2sp / hk2sp 等预设）
 * 详见同目录 LICENSE / THIRD_PARTY_LICENSES.md。
 *
 * 本项目默认策略：
 *   - 转繁体：cn → tw（台湾字形繁体，不强行改写成台湾词汇，如 软件→軟件）
 *   - 转简体：twp → cn（带词汇表，如 軟體→软件、滑鼠→鼠标、資訊→信息）
 *
 * Converter 构建 Trie 成本较高，函数式单例缓存，仅首次调用构建。
 */
import { Converter, type ConverterFunction } from './opencc/cn2t'
import { Converter as T2CnConverter, type ConverterFunction as T2CnConverterFunction } from './opencc/t2cn'

/** 阅读字符集：simp = 简体；trad = 繁体 */
export type ChineseCharSet = 'simp' | 'trad'

let s2tConverter: ConverterFunction | null = null
let t2sConverter: T2CnConverterFunction | null = null

/** 简体 → 繁体转换函数（懒构建 + 缓存） */
export function getTraditionalConverter(): ConverterFunction {
  if (!s2tConverter) s2tConverter = Converter({ from: 'cn', to: 'tw' })
  return s2tConverter
}

/** 繁体 → 简体转换函数（懒构建 + 缓存） */
export function getSimplifiedConverter(): T2CnConverterFunction {
  if (!t2sConverter) t2sConverter = T2CnConverter({ from: 'twp', to: 'cn' })
  return t2sConverter
}

/** 简体文本转繁体 */
export function toTraditional(text: string): string {
  if (!text) return text
  return getTraditionalConverter()(text)
}

/** 繁体文本转简体（含两岸词汇对照，如 軟體→软件） */
export function toSimplified(text: string): string {
  if (!text) return text
  return getSimplifiedConverter()(text)
}

/** 按阅读字符集转换文本 */
export function convertChinese(text: string, charSet: ChineseCharSet): string {
  if (!text) return text
  return charSet === 'trad' ? toTraditional(text) : toSimplified(text)
}
