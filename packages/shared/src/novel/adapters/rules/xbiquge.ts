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
  rank: {
    pages: {
      hot: '/top/all_0_1.html',
      good: '/top/month_0_1.html',
      new: '/top/week_0_1.html',
      finish: '/full/',
    },
    fallback: '/',
    rules: {
      wrapContainer: { selector: 'dl' },
      pathname: { selector: 'h3 a' },
      bookName: { selector: 'h3 a' },
      image: { selector: 'dt a img' },
      pagination: { selector: '.pagination .page-item.disabled .page-link' },
    },
  },
  category: {
    categories: [
      { id: 'list1', name: '玄幻' },
      { id: 'list2', name: '武侠' },
      { id: 'list3', name: '都市' },
      { id: 'list4', name: '历史' },
      { id: 'list5', name: '网游' },
      { id: 'list6', name: '科幻' },
      { id: 'list7', name: '言情' },
      { id: 'list8', name: '其他' },
    ],
    listUrl: '/list{s}/',
    pageUrl: '/list{s}/{page}.html',
    rules: {
      wrapContainer: { selector: 'dl' },
      pathname: { selector: 'h3 a' },
      bookName: { selector: 'h3 a' },
      image: { selector: 'dt a img' },
      pagination: { selector: '.pagination .page-item.disabled .page-link' },
    },
  },
}
export default rule
