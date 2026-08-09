import type { ComicSourceRule } from '../rule-types'
import zymk from './zymk'

/**
 * 内置规则漫画源列表
 *
 * 目前内置一个规则源：
 *   - zymk (www.zymk.cn 知音漫客)：详情 + 目录 + 正文 + 排行榜（fixture 2026-08-09 验证）
 *
 * 新增规则源：在 rules/ 下加一个默认导出 ComicSourceRule 的文件，然后在此注册即可，
 * 无需改任何业务代码（RuleBasedComicAdapter 按规则字段自动声明 capabilities）。
 */
export const builtInRules: ComicSourceRule[] = [
  zymk,
]
