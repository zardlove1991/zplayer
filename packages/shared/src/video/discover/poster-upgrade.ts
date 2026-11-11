// 豆瓣封面 URL 尺寸升级（MarcoMovie 借鉴 S10，自 Marco ImageLoader.upgradePosterUrl 收编）。
// 豆瓣分类接口给 s_ratio 小图（~130px），大卡/横幅直接用会放大数倍糊成色块；同一路径
// 存在 m/l 大图档。zplayer 封面来源只有豆瓣（无 tmdb/bilibili/bgm 场景），故只实现
// doubanio 一条规则；此前为 HomeHeroCarousel 组件内联实现，此处收编为唯一实现。
const DOUBAN_SMALL_MARKER = '/view/photo/s_ratio_poster/'
const DOUBAN_LARGE_MARKER = '/view/photo/l_ratio_poster/'

/** 豆瓣封面升级到 l_ratio 大图：命中 s_ratio 路径则替换，否则原样返回。
 * 纯字符串函数，无请求；大图 404 由消费方既有 @error 回退兜底（hero 渐变/rail 两级回退）。 */
export function upgradeDoubanPosterUrl(url: string): string {
  if (!url) return url
  if (!url.includes(DOUBAN_SMALL_MARKER)) return url
  return url.replace(DOUBAN_SMALL_MARKER, DOUBAN_LARGE_MARKER)
}