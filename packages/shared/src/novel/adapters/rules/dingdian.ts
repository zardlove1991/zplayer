import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  name: '顶点小说',
  origin: 'https://www.dingdian911.com',
  charset: 'gbk',
  search: {
    pathname: '/s.php',
    method: 'post',
    queryType: 'FormData',
    query: {
      submit: '',
      type: 'articlename',
      s: { type: 'query' },
    },
    rules: {
      wrapContainer: { selector: '.soulist ul li' },
      infomation: {
        bookName: { selector: '.name a' },
        author: { selector: '.zuo a' },
        pathname: { selector: '.name a' },
        categories: { selector: '.lei a' },
        latestChapter: { selector: '.jie a' },
      },
    },
  },
  catalogs: {
    rules: {
      wrapContainer: { selector: '.zhangjie ul li a' },
      infomation: {
        bookName: { selector: 'meta[property="og:novel:book_name"]' },
        author: { selector: 'meta[property="og:novel:author"]' },
        image: { selector: 'meta[property="og:image"]' },
        categories: { selector: 'meta[property="og:novel:category"]' },
        latestChapter: { selector: 'meta[property="og:novel:lastest_chapter_name"]' },
        latestUpdateTime: { selector: 'meta[property="og:novel:update_time"]' },
        description: { selector: 'meta[property="og:description"]' },
      },
    },
  },
  content: {
    rules: {
      wrapContainer: { selector: '.neirong #txt' },
      titleContainer: { selector: '.neirong h1' },
      lineBreak: 'br',
    },
  },
}
export default rule
