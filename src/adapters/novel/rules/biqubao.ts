import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  name: '笔趣E',
  origin: 'https://www.biqubao10.com',
  search: {
    pathname: '/search.php',
    method: 'get',
    query: { keyword: { type: 'query' } },
    rules: {
      wrapContainer: { selector: '.result-list .result-item' },
      infomation: {
        image: { selector: '.result-game-item-pic a img', subPath: true },
        bookName: { selector: '.result-game-item-detail .result-item-title a' },
        author: {
          selector: '.result-game-item-info .result-game-item-info-tag',
          nthchild: 0,
          handler: { replace: '作者：' },
        },
        pathname: { selector: '.result-game-item-detail .result-item-title a' },
        categories: {
          selector: '.result-game-item-info .result-game-item-info-tag',
          nthchild: 1,
          handler: { replace: '类型：' },
        },
        latestChapter: { selector: '.result-game-item-info-tag-item' },
      },
    },
  },
  catalogs: {
    rules: {
      wrapContainer: { selector: '#list dl dd a' },
      infomation: {
        bookName: { selector: 'meta[property="og:novel:book_name"]' },
        author: { selector: 'meta[property="og:novel:author"]' },
        image: { selector: 'meta[property="og:image"]' },
        categories: { selector: 'meta[property="og:novel:category"]' },
        latestChapter: { selector: 'meta[property="og:novel:latest_chapter_name"]' },
        latestUpdateTime: { selector: 'meta[property="og:novel:update_time"]' },
        description: { selector: 'meta[property="og:description"]' },
      },
    },
  },
  content: {
    rules: {
      lineBreak: 'br',
      wrapContainer: { selector: '#content' },
      titleContainer: { selector: '.bookname h1' },
    },
  },
}
export default rule
