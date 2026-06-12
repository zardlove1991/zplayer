import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  name: '唐三中文网',
  origin: 'http://www.xtangsanshu.com',
  search: {
    pathname: '/s.php',
    method: 'get',
    query: {
      ie: 'utf-8',
      s: { type: 'date' },
      q: { type: 'query' },
    },
    rules: {
      wrapContainer: { selector: '.so_list .bookbox' },
      infomation: {
        image: { selector: '.bookimg img', subPath: true },
        bookName: { selector: '.bookname' },
        author: { selector: '.author', handler: { replace: '作者：' } },
        pathname: { selector: '.bookname a' },
        categories: { selector: '.cat', handler: { replace: '分类：' } },
        latestChapter: { selector: '.update a' },
      },
    },
  },
  catalogs: {
    rules: {
      wrapContainer: { selector: '.listmain dd a' },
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
      wrapContainer: { selector: '#content' },
      titleContainer: { selector: '.content h1' },
    },
  },
}
export default rule
