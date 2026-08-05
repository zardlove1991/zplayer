import type { NovelSourceRule } from '../rule-types'

/**
 * 笔趣阁 biquwu (biquwu.cc) 规则书源
 *
 * 杰奇 CMS 皮肤站，DOM 结构与 fsshu.com 完全一致（互为镜像）：
 *   搜索: GET  https://www.biquwu.cc/search.php?q={keyword}
 *   书页: GET  https://www.biquwu.cc/biquge/{cid}_{bid}/      （含目录）
 *   章节: GET  https://www.biquwu.cc/biquge/{cid}_{bid}/{ch}.html
 *
 * 与 fsshu 的差异：bookId 用 {cid}_{bid} 格式（如 126_126651），fsshu 用纯数字。
 */
const rule: NovelSourceRule = {
  name: '笔趣阁',
  origin: 'https://www.biquwu.cc',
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
