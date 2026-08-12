import type { NovelSourceRule } from '../rule-types'

/**
 * 笔趣阁 biquge1 (www.biquge1.com) 规则书源
 *
 * 杰奇 CMS 皮肤站，DOM 结构与 fsshu/biquwu 一致（2026-08-11 实测验证）：
 *   搜索: GET  https://www.biquge1.com/search.php?q={keyword}
 *   书页: GET  https://www.biquge1.com/{cid}/{bid}/      （含目录，bookId 格式 124/124954）
 *   章节: GET  https://www.biquge1.com/{cid}/{bid}/{ch}.html （正文 <article class="font_max">）
 *   榜单: /top/{all|month|week}_0_1.html + /full/
 *   分类: /list1/~/list8/（玄幻/武侠/都市/历史/网游/科幻/言情/其他）
 *
 * 说明：biquge1 原为硬编码适配器（sites/biquge1.ts），空壳化后内置源关闭；
 * 该站是杰奇 CMS，可完整表达为规则源，随聚合插件导入即用。
 */
const rule: NovelSourceRule = {
  name: '笔趣阁1',
  origin: 'https://www.biquge1.com',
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
      // 目录分页 index_N.html（杰奇 CMS）：第 1 页详情内联，2..N 页 /cid/bid/index_N.html
      pagination: { selector: '.pagination' },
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
      // 章内分页：长章拆成 base.html / base_2.html ... base_M.html，正文带「第(N/M)页」标记；
      // subPageUrl 让阅读器能 1/3 页渲染 + 滚到底懒加载下一页（getChapterPage）
      subPageUrl: '{base}_{page}.html',
      // 总页数取自正文「第(1/3)页」分母（括号可有可无）
      pageCountPattern: '第\\s*\\(?\\s*\\d+\\s*/\\s*(\\d+)\\s*\\)?\\s*页',
      // 页内「下一章」链接(id^=next)在中间页指向下一页、末页指向下一章 → 整章递归拼接兜底
      pagination: { selector: 'a[id^="next"]' },
      // 剥掉正文里的「第(N/M)页」分页标记
      filterTxt: '第\\s*\\(\\d+/\\d+\\)\\s*页',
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
      { id: '1', name: '玄幻' },
      { id: '2', name: '武侠' },
      { id: '3', name: '都市' },
      { id: '4', name: '历史' },
      { id: '5', name: '网游' },
      { id: '6', name: '科幻' },
      { id: '7', name: '言情' },
      { id: '8', name: '其他' },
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