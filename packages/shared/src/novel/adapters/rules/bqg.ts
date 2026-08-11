import type { NovelSourceRule } from '../rule-types'

/**
 * 笔趣阁 bqg (bqg50.com) 规则书源
 *
 * 杰奇 CMS 皮肤站，结构与 biquwu/fsshu 一致。
 * bqg 系列域名是笔趣阁常见的活跃镜像之一。
 * 已实测：bqg50.com 连接失败（域名疑似失效），rank/category 移除，待域名恢复可再验证。
 */
const rule: NovelSourceRule = {
  name: '笔趣阁bqg',
  origin: 'https://www.bqg50.com',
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
