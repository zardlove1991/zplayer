import type { NovelSourceRule } from '../rule-types'
import dingdian from './dingdian'

/**
 * 内置规则书源列表
 *
 * 已移除：
 *   - biqubao (biqubao10.com)：Cloudflare "Just a moment" JS 挑战，proxy 的 Node
 *     fetch 无法过，长期 403。
 *   - tangsanshu (xtangsanshu.com)：域名 301 跳转到 .info，且 .info 也已不可达。
 */
export const builtInRules: NovelSourceRule[] = [
  dingdian,
]
