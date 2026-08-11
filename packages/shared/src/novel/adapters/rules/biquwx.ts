import type { NovelSourceRule } from '../rule-types'

/**
 * 笔趣阁 biquwx (biquwx.la) 规则书源
 *
 * 杰奇 CMS 皮肤站，结构与 biquwu/fsshu 一致。
 * 该系列域名经常更换，.la 后缀的镜像可用性较高。
 * 已实测：biquwx.la 301 跳到 xbiquwk.com，无杰奇榜单/分类结构（/top、/full 均 404，分类为 /list/1_1.html），故不声明 rank/category。
 */
const rule: NovelSourceRule = {
  name: '笔趣阁wx',
  origin: 'https://www.biquwx.la',
  search: {
    pathname: '/search.php',
    method: 'get',
    query: {
      q: { type: 'query' },
    },
    rules: {
      wrapContainer: { selector: 'dl' },
      infomation: {
        bookName: { selector: 'h3 a' },
        author: { selector: 'dd.book_other span' },
        pathname: { selector: 'h3 a' },
        latestChapter: { selector: 'dd.book_other:last-child a' },
        image: { selector: 'dt a img' },
      },
    },
  },
  catalogs: {
    rules: {
      wrapContainer: { selector: '.book_list2 a' },
      infomation: {
        bookName: { selector: 'meta[property="og:novel:book_name"]' },
        author: { selector: 'meta[property="og:novel:author"]' },
        image: { selector: 'meta[property="og:image"]', subPath: true },
        categories: { selector: 'meta[property="og:novel:category"]' },
        latestChapter: { selector: 'meta[property="og:novel:latest_chapter_name"]' },
        latestUpdateTime: { selector: 'meta[property="og:novel:update_time"]' },
        description: { selector: 'meta[property="og:description"]' },
      },
    },
  },
  content: {
    rules: {
      wrapContainer: { selector: 'article.font_max' },
      lineBreak: 'br',
    },
  },
}
export default rule
