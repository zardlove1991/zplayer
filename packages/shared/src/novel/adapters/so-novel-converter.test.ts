import { describe, it, expect } from 'vitest'
import { convertSoNovelRule, parseImportRules, isSoNovelRule, type SoNovelRule } from './so-novel-converter'

// 样例取自 so-novel bundle/rules/main.json（freeok/so-novel）
const ranwen8: SoNovelRule = {
  url: 'https://www.ranwen8.cc/',
  name: '燃文小说网',
  search: {
    url: 'https://www.ranwen8.cc/search.html',
    method: 'post',
    data: '{submit: 搜索, s: %s}',
    result: 'body > div.padding > div > table > tbody > tr',
    bookName: 'td:nth-child(1) > a',
    author: 'td:nth-child(3)',
    latestChapter: 'td:nth-child(2) > a',
  },
  book: {
    url: 'https://www.ranwen8.cc/book/(.*?)/',
    bookName: 'meta[property="og:title"]',
    author: '#info > h1 > small > a',
    coverUrl: 'meta[property="og:image"]@js:r=\'https://www.ranwen8.cc\'+r',
  },
  toc: {
    url: 'https://www.ranwen8.cc/book/%s/index_1.html',
    item: 'body > div:nth-child(4) > div > ul > li > a',
    nextPage: 'body > div:nth-child(4) > div > div > select > option',
  },
  chapter: {
    title: '#jsnc_l > div > h1',
    content: '#htmlContent@js:var qsbs={};r=r.replace(/<script>document.writeln(qsbs.bb(\'([^\']+)\'))<\\/script>/g,function(a,b){return b});',
    paragraphTag: '<br>+',
    filterTxt: '首发：~小÷说◎网】，♂小÷说◎网】，',
    nextPage: '#link-next',
  },
}

const shuhaige: SoNovelRule = {
  url: 'https://www.shuhaige.net/',
  name: '书海阁小说网',
  search: {
    url: 'https://www.shuhaige.net/search.html',
    method: 'post',
    data: '{searchkey: %s, searchtype: all}',
    cookies: "waf_sc=''; HMACCOUNT=''",
    result: '#sitembox > dl',
    bookName: 'dd > h3 > a',
    author: 'dd:nth-child(3) > span:nth-child(1)',
  },
  book: { intro: '#intro > p:nth-child(1)' },
  toc: { item: 'dl > dt:nth-of-type(2) ~ dd > a' },
  chapter: {
    title: '.bookname > h1',
    content: '#content',
    paragraphTagClosed: true,
    filterTxt: '\\(本章完\\)',
    filterTag: '.bottem2, hr, script, table',
    nextPage: '#pager_next',
  },
}

const yeudusk: SoNovelRule = {
  url: 'http://www.yeudusk.com/',
  name: '阅读库',
  search: {
    url: 'http://www.yeudusk.com/modules/article/search.php?q=%s',
    method: 'get',
    result: '#jieqi_page_contents > div > div:nth-child(2)',
    bookName: 'div:nth-child(1) > span > a',
    author: 'div:nth-child(2) > span:nth-child(2)',
  },
  book: { url: 'http://www.yeudusk.com/book/(.*?)/' },
  toc: {
    url: 'http://www.yeudusk.com/html/0/%s/',
    item: 'ul > li > a',
  },
  chapter: { title: '#cont > h1', content: '#clickeye_content', paragraphTag: '<br>+' },
}

describe('convertSoNovelRule', () => {
  it('POST 搜索 + cookies + 目录模板 + qsbs 正文（燃文小说网）', () => {
    const r = convertSoNovelRule(ranwen8)
    expect(r.name).toBe('燃文小说网')
    expect(r.origin).toBe('https://www.ranwen8.cc')

    expect(r.search?.pathname).toBe('/search.html')
    expect(r.search?.method).toBe('post')
    expect(r.search?.query).toEqual({ submit: '搜索', s: { type: 'query' } })
    expect(r.search?.rules.wrapContainer.selector).toBe('body > div.padding > div > table > tbody > tr')
    expect(r.search?.rules.infomation.bookName.selector).toBe('td:nth-child(1) > a')
    expect(r.search?.rules.infomation.pathname.selector).toBe('td:nth-child(1) > a')

    expect(r.catalogs?.idRegex).toBe('https://www.ranwen8.cc/book/(.*?)/')
    expect(r.catalogs?.urlTemplate).toBe('https://www.ranwen8.cc/book/%s/index_1.html')
    expect(r.catalogs?.rules.pagination?.selector).toBe('body > div:nth-child(4) > div > div > select > option')
    // book.bookName 非标准 OG title，规则优先；作者走规则；其余回退 OG meta
    expect(r.catalogs?.rules.infomation.bookName?.selector).toBe('meta[property="og:title"]')
    expect(r.catalogs?.rules.infomation.author?.selector).toBe('#info > h1 > small > a')
    expect(r.catalogs?.rules.infomation.latestChapter?.selector).toBe('meta[property="og:novel:latest_chapter_name"]')
    // @js:r='origin'+r → subPath
    expect(r.catalogs?.rules.infomation.image).toMatchObject({ selector: 'meta[property="og:image"]', subPath: true })

    expect(r.content?.rules.wrapContainer.selector).toBe('#htmlContent')
    expect(r.content?.rules.titleContainer?.selector).toBe('#jsnc_l > div > h1')
    expect(r.content?.rules.paragraphTag).toBe('<br>+')
    expect(r.content?.rules.filterTxt).toBe('首发：~小÷说◎网】，♂小÷说◎网】，')
    expect(r.content?.rules.pagination?.selector).toBe('#link-next')
    expect(r.content?.handler?.decodeQsbsBase64).toBe(true)
  })

  it('OG meta 兜底 + paragraphTagClosed + filterTag（书海阁小说网）', () => {
    const r = convertSoNovelRule(shuhaige)
    expect(r.search?.cookies).toBe("waf_sc=''; HMACCOUNT=''")
    expect(r.search?.query).toEqual({ searchkey: { type: 'query' }, searchtype: 'all' })

    expect(r.catalogs?.urlTemplate).toBeUndefined()
    expect(r.catalogs?.rules.infomation.bookName?.selector).toBe('meta[property="og:novel:book_name"]')
    expect(r.catalogs?.rules.infomation.author?.selector).toBe('meta[property="og:novel:author"]')
    expect(r.catalogs?.rules.infomation.description?.selector).toBe('#intro > p:nth-child(1)')
    expect(r.catalogs?.rules.infomation.image?.selector).toBe('meta[property="og:image"]')
    expect(r.catalogs?.rules.infomation.image?.subPath).toBeUndefined()

    expect(r.content?.rules.paragraphTagClosed).toBe(true)
    expect(r.content?.rules.filterTag).toBe('.bottem2, hr, script, table')
    expect(r.content?.rules.pagination?.selector).toBe('#pager_next')
    expect(r.content?.handler?.decodeQsbsBase64).toBeUndefined()
  })

  it('GET 搜索把 URL 查询参数转 query（阅读库）', () => {
    const r = convertSoNovelRule(yeudusk)
    expect(r.search?.method).toBe('get')
    expect(r.search?.pathname).toBe('/modules/article/search.php')
    expect(r.search?.query).toEqual({ q: { type: 'query' } })
    expect(r.catalogs?.urlTemplate).toBe('http://www.yeudusk.com/html/0/%s/')
  })

  it('img 选择器封面缺 @src 时自动取 src 属性', () => {
    const ujxsw: SoNovelRule = {
      url: 'http://www.ujxsw.org/',
      name: '悠久小说网',
      book: { url: 'http://www.ujxsw.org/book/(.*?)/', coverUrl: '#bookimg > a > img' },
      toc: { url: 'http://www.ujxsw.org/read/%s/', item: '#readerlist > ul > li > a' },
      chapter: { content: '#mlfy_main_text > div.read-content > p' },
    }
    const r = convertSoNovelRule(ujxsw)
    expect(r.catalogs?.rules.infomation.image).toMatchObject({ selector: '#bookimg > a > img', type: 'element', attr: 'src' })
  })

  it('缺 toc.item / chapter.content / disabled search 时对应能力关闭', () => {
    const noToc: SoNovelRule = { url: 'https://a.com/', name: 'A', search: { disabled: true, url: 'https://a.com/s' } }
    const r = convertSoNovelRule(noToc)
    expect(r.search).toBeUndefined()
    expect(r.catalogs).toBeUndefined()
    expect(r.content).toBeUndefined()
  })
})

describe('parseImportRules', () => {
  it('accepts a single zplayer rule object', () => {
    const rule = { name: 'Z', origin: 'https://z.com', search: {} }
    const rules = parseImportRules(JSON.stringify(rule))
    expect(rules).toHaveLength(1)
    expect(rules[0].origin).toBe('https://z.com')
  })

  it('accepts an array of zplayer rules and skips invalid entries', () => {
    const rules = parseImportRules(JSON.stringify([
      { name: 'A', origin: 'https://a.com' },
      { name: 'B' }, // missing origin -> skipped
      { origin: 'https://c.com' }, // missing name -> skipped
      'junk',
    ]))
    expect(rules).toHaveLength(1)
    expect(rules[0].name).toBe('A')
  })

  it('auto-converts raw so-novel rules', () => {
    const rules = parseImportRules(JSON.stringify({
      url: 'https://www.shuhaige.net/',
      name: 'shuhaige',
      search: {
        url: 'https://www.shuhaige.net/search.html',
        method: 'post',
        data: '{searchkey: %s, searchtype: all}',
        result: '#sitembox > dl',
        bookName: 'dd > h3 > a',
        author: 'dd:nth-child(3) > span:nth-child(1)',
      },
      book: { intro: '#intro > p:nth-child(1)' },
      toc: { item: 'dl > dt:nth-of-type(2) ~ dd > a' },
      chapter: { title: '.bookname > h1', content: '#content' },
    }))
    expect(rules).toHaveLength(1)
    expect(rules[0].name).toBe('shuhaige')
    expect(rules[0].origin).toBe('https://www.shuhaige.net')
    expect(rules[0].search?.method).toBe('post')
    expect(rules[0].catalogs).toBeDefined()
    expect(rules[0].content).toBeDefined()
  })

  it('skips disabled so-novel rules and supports mixed arrays', () => {
    const rules = parseImportRules(JSON.stringify([
      { url: 'https://x.com/', name: 'X', disabled: true, toc: { item: 'a' } },
      { name: 'Z', origin: 'https://z.com' },
    ]))
    expect(rules).toHaveLength(1)
    expect(rules[0].name).toBe('Z')
  })

  it('throws on invalid JSON', () => {
    expect(() => parseImportRules('{oops')).toThrow()
  })

  it('isSoNovelRule distinguishes formats', () => {
    expect(isSoNovelRule({ url: 'https://a.com/', name: 'A' })).toBe(true)
    expect(isSoNovelRule({ origin: 'https://a.com', name: 'A' })).toBe(false)
    expect(isSoNovelRule(null)).toBe(false)
  })
})
