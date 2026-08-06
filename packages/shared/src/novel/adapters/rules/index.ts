import type { NovelSourceRule } from '../rule-types'
import biquwu from './biquwu'
import dingdian from './dingdian'
import xbiquge from './xbiquge'
import biquwx from './biquwx'
import bqg from './bqg'

/**
 * 内置规则书源列表
 *
 * 当前可用源（全部杰奇 CMS 骨架，搜索+详情+阅读全链路）：
 *   - biquwu (biquwu.cc)：fsshu 镜像，UTF-8
 *   - dingdian (dingdian911.com)：GBK 编码，POST 搜索
 *   - xbiquge (xbiquge.la)：笔趣阁 .la 系列
 *   - biquwx (biquwx.la)：笔趣阁 .la 系列镜像
 *   - bqg (bqg50.com)：笔趣阁 bqg 系列
 *
 * 注意：笔趣阁类站点域名经常更换，如果某个源搜索无结果或加载失败，
 * 大概率是域名失效或 CDN 变更，需要更新 origin。
 *
 * 已移除：
 *   - biqubao (biqubao10.com)：Cloudflare "Just a moment" JS 挑战，proxy 的 Node
 *     fetch 无法过，长期 403。
 *   - tangsanshu (xtangsanshu.com)：域名 301 跳转到 .info，且 .info 也已不可达。
 */
export const builtInRules: NovelSourceRule[] = [
  biquwu,
  dingdian,
  xbiquge,
  biquwx,
  bqg,
]
