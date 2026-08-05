import type { NovelSourceRule } from '../rule-types'
import biquwu from './biquwu'
import dingdian from './dingdian'

/**
 * 内置规则书源列表
 *
 * 当前可用源：
 *   - biquwu (biquwu.cc)：杰奇 CMS，fsshu 镜像，搜索+详情+阅读全链路（DoH 验证 2026-08）
 *   - dingdian (dingdian911.com)：GBK 编码，POST 搜索
 *
 * 已移除：
 *   - biqubao (biqubao10.com)：Cloudflare "Just a moment" JS 挑战，proxy 的 Node
 *     fetch 无法过，长期 403。
 *   - tangsanshu (xtangsanshu.com)：域名 301 跳转到 .info，且 .info 也已不可达。
 */
export const builtInRules: NovelSourceRule[] = [
  biquwu,
  dingdian,
]
