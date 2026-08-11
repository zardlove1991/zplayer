import type { NovelSourceRule } from '../rule-types'

/**
 * 笔趣阁 xbiquge (xbiquge.la) 规则书源
 *
 * 杰奇 CMS 皮肤站，结构与 biquwu/fsshu 一致：
 *   搜索: GET  /search.php?q={keyword}  (结果 dl 列表)
 *   书页: GET  /biquge_{cid}/{bid}/      （目录 .book_list2 a）
 *   章节: GET  /biquge_{cid}/{bid}/{ch}.html  （正文 article.font_max）
 *
 * bookId 格式: {cid}_{bid}（如 15_15239）
 * 已实测：xbiquge.la 301 跳到 xbiqugu.la，分类/榜单为独立 URL（/xuanhuanxiaoshuo/、/paihangbang/），非杰奇结构，rank/category 已移除。
 */
const rule: NovelSourceRule = {
  name: '笔趣阁xb',
  origin: 'https://www.xbiquge.la',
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
