import type { NovelSourceRule } from '../rule-types'
import biquwu from './biquwu'
import biquge1 from './biquge1'
import dingdian from './dingdian'
import biquwx from './biquwx'
import biqu22 from './biqu22'
import shuhaige from './shuhaige'
import ranwen8 from './ranwen8'
import wxsy from './wxsy'
import ujxsw from './ujxsw'
import xbiquwk from './xbiquwk'
import yeudusk from './yeudusk'

/**
 * 内置规则书源列表
 *
 * 第一组（杰奇 CMS 骨架，搜索+详情+阅读全链路）：
 *   - biquwu (biquwu.cc)：fsshu 镜像，UTF-8
 *   - biquge1 (www.biquge1.com)：杰奇 CMS 皮肤站，2026-08 由硬编码适配器改写为规则（原 sites/biquge1.ts）
 *   - dingdian (dingdian911.com)：GBK 编码，POST 搜索
 *   - biquwx (biquwx.la)：笔趣阁 .la 系列镜像
 *
 * 第二组（2026-08 移植自 so-novel freeok/so-novel main.json）：
 *   - biqu22 (www.22biqu.com)：杰奇皮肤站，POST 搜索 + select 下拉分页目录；
 *     meta 拼写错误用 og:novel:lastest_chapter_name（与 so-novel 一致）。
 *     2026-08 实测当前网络 curl 000 不可达，不同网络可自行验证。
 *   - shuhaige (www.shuhaige.net)：POST 搜索带 Cookie；so-novel 标注搜索过快会
 *     限流丢包，聚合搜索 8s 超时可能命中；详情/阅读稳定。
 *   - ranwen8 (www.ranwen8.cc)：qsbs base64 正文解码（handler.decodeQsbsBase64）。
 *   - wxsy (www.wxsy.net)：qsbs base64 正文解码 + filterTag 删广告；so-novel 标注
 *     搜索/详情/章节有限流；目录隐藏 li 的 @js 处理未移植（分页失败宽容）。
 *   - ujxsw (www.ujxsw.org)：明文 HTTP，APP 端 ATS/cleartext 会拦截，H5 走
 *     /__proxy/ 正常；so-novel 标注"下载速度快"，搜索可用性未验证。
 *   - xbiquwk (www.xbiquwk.com)：明文 HTTP（同上）；so-novel 无标注，搜索可用性
 *     未验证。
 *   - yeudusk (www.yeudusk.com)：GET 搜索；明文 HTTP（同上）；so-novel 无标注，
 *     搜索可用性未验证。
 *
 * 注意：笔趣阁类站点域名经常更换，如果某个源搜索无结果或加载失败，
 * 大概率是域名失效或 CDN 变更，需要更新 origin。
 *
 * 已移除：
 *   - biqubao (biqubao10.com)：Cloudflare "Just a moment" JS 挑战，proxy 的 Node
 *     fetch 无法过，长期 403。
 *   - tangsanshu (xtangsanshu.com)：域名 301 跳转到 .info，且 .info 也已不可达。
 *   - xbiquge (xbiquge.la)：2026-08 实测 SSL 证书过期，TLS 无法建立；规则文件保留，
 *     待域名恢复时可重新启用。
 *   - bqg (bqg50.com)：2026-08 实测 DNS 无法解析，域名失效；规则文件保留，
 *     待域名恢复时可重新启用。
 */
export const builtInRules: NovelSourceRule[] = [
  biquwu,
  biquge1,
  dingdian,
  biquwx,
  biqu22,
  shuhaige,
  ranwen8,
  wxsy,
  ujxsw,
  xbiquwk,
  yeudusk,
]
