/**
 * aaatxt (aaatxt.com) novel adapter — pure HTML crawling.
 *
 * 移植自 go-novel-dl/internal/site/aaatxt.go，DOM 解析用 node-html-parser。
 *
 * 站点结构（与笔趣阁 CMS 不同，是另一套表格模板）：
 *   搜索: GET  https://www.aaatxt.com/search.php?keyword={kw}&submit=
 *   书页: GET  https://www.aaatxt.com/shu/{id}.html         （含目录 #ml）
 *   章节: GET  https://www.aaatxt.com/yuedu/{cid}.html       （cid 形如 12345_67890）
 */
import type { INovelAdapter, NovelBook, NovelCapabilities, NovelChapter, NovelSearchResult } from '../types'
import { parse } from 'node-html-parser'
import type { HTMLElement } from 'node-html-parser'
import { fetchText, cleanText } from '../utils'

const BASE_URL = 'https://www.aaatxt.com'

const BOOK_RE = /\/shu\/(\d+)\.html/
const CHAPTER_RE = /\/yuedu\/(\d+_\d+)\.html/

function absUrl(href: string): string {
  if (!href) return ''
  if (href.startsWith('http')) return href
  if (href.startsWith('//')) return `https:${href}`
  return `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`
}

/** 元素的"直系文本"（仅直接子文本节点，不含嵌套元素文本），对齐 Go 的 aaatxtDirectText */
function directText(el: HTMLElement | null): string {
  if (!el) return ''
  // innerHTML 第一个子标签之前的部分即直系文本
  return cleanText((el.innerHTML || '').replace(/<[\s\S]*$/, ''))
}

/** innerHTML 里 <br>/</p>/</div> 转换行后取纯文本 */
function textWithBreaks(el: HTMLElement | null): string {
  if (!el) return ''
  const html = (el.innerHTML || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
  return parse(html).textContent || ''
}

/** 广告/提示行过滤：对齐 Go 的 isAaatxtAdLine */
function isAdLine(line: string): boolean {
  const t = line.trim()
  if (!t) return true
  return /按键盘上方向键|未阅读完|加入书签|已便下次继续阅读|更多原创手机电子书|免费TXT小说下载/.test(t)
}

export class AaatxtAdapter implements INovelAdapter {
  readonly key = 'aaatxt'
  readonly name = '3A小说'
  readonly capabilities: NovelCapabilities = { search: true, detail: true, read: true, rank: false }

  async search(keyword: string): Promise<NovelSearchResult[]> {
    keyword = keyword?.trim()
    if (!keyword) return []

    const html = await fetchText(`${BASE_URL}/search.php?keyword=${encodeURIComponent(keyword)}&submit=`)
    if (!html) return []

    const root = parse(html)
    const results: NovelSearchResult[] = []
    const seen = new Set<string>()

    // 结果是 <table>，祖先需同时含 .list 和 .sort
    for (const table of root.querySelectorAll('table')) {
      if (!table.closest('.list') || !table.closest('.sort')) continue
      const titleLink = table.querySelector('.name a')
      if (!titleLink) continue
      const href = titleLink.getAttribute('href') || ''
      const m = href.match(BOOK_RE)
      if (!m) continue
      const bookId = m[1]
      if (seen.has(bookId)) continue
      seen.add(bookId)

      // 作者：.size td 文本里取 "上传:" 前缀的 token
      let author = ''
      const sizeText = cleanText(table.querySelector('td.size')?.textContent || '')
      for (const token of sizeText.split(/\s+/)) {
        const v = token.replace(/^上传[:：]/, '').trim()
        if (v && v !== token) { author = v; break }
      }

      // 简介：.intro td 文本，截到 "更新:" 之前
      const introText = cleanText(table.querySelector('td.intro')?.textContent || '')
      const description = introText.split(/更新[:：]/)[0].trim()

      let coverUrl = table.querySelector('.cover img')?.getAttribute('src') || ''
      if (coverUrl && !coverUrl.startsWith('http'))
        coverUrl = coverUrl.startsWith('//') ? `https:${coverUrl}` : `${BASE_URL}${coverUrl}`

      results.push({
        site: this.key,
        bookId,
        title: cleanText(titleLink.textContent || ''),
        author,
        coverUrl,
        description,
        url: `${BASE_URL}/shu/${bookId}.html`,
      })
    }
    return results
  }

  async getBookDetail(bookId: string): Promise<NovelBook> {
    bookId = bookId?.trim()
    if (!bookId) throw new Error('aaatxt: bookId is required')

    const url = `${BASE_URL}/shu/${bookId}.html`
    const html = await fetchText(url)
    if (!html) throw new Error('aaatxt: 获取详情页失败')

    const root = parse(html)

    // 标题：.xiazai h1 的直系文本（避免抓到嵌套的下载链接文字），空则回退全文本
    const h1 = root.querySelector('.xiazai h1')
    let title = directText(h1) || cleanText(h1?.textContent || '') || '未知书名'
    const author = cleanText(root.querySelector('#author a')?.textContent || '') || '未知作者'
    const description = cleanText(root.querySelector('#jj p')?.textContent || '')

    let coverUrl = root.querySelector('#txtbook .fm img')?.getAttribute('src')
      || root.querySelector('#txtbook.fm img')?.getAttribute('src') || ''
    if (coverUrl && !coverUrl.startsWith('http'))
      coverUrl = coverUrl.startsWith('//') ? `https:${coverUrl}` : `${BASE_URL}${coverUrl}`

    const tags: string[] = []
    const genre = cleanText(root.querySelector('#submenu a.lan')?.textContent || '')
    if (genre) tags.push(genre)

    // 章节：#ml 下的 <a>，cid 取 /yuedu/(\d+_\d+)\.html
    const chapters: NovelChapter[] = []
    const seen = new Set<string>()
    for (const a of root.querySelectorAll('#ml a')) {
      const href = a.getAttribute('href') || ''
      const m = href.match(CHAPTER_RE)
      if (!m) continue
      const cid = m[1]
      if (seen.has(cid)) continue
      const chTitle = cleanText(a.textContent || '')
      if (!chTitle) continue
      seen.add(cid)
      chapters.push({ id: cid, title: chTitle, url: absUrl(href) })
    }

    return {
      site: this.key,
      bookId,
      title,
      author,
      description,
      coverUrl,
      tags,
      sourceUrl: url,
      chapters,
    }
  }

  async getChapterContent(_bookId: string, chapterId: string, chapterUrl?: string): Promise<string> {
    if (!chapterUrl) throw new Error('aaatxt: chapter URL is required')
    chapterId = chapterId?.trim()

    const html = await fetchText(chapterUrl)
    if (!html) throw new Error('aaatxt: 获取章节失败')

    const root = parse(html)
    const chapter = root.querySelector('div.chapter')
    if (!chapter) throw new Error('aaatxt: 正文 div.chapter 未找到')

    // aaatxtChapterParagraphs：遍历文本节点按行取，过滤广告/提示行
    const lines = textWithBreaks(chapter)
      .split('\n')
      .map(l => l.trim())
      .filter(l => !!l && !isAdLine(l))

    if (!lines.length) throw new Error('aaatxt: 章节内容为空')
    return lines.join('\n')
  }
}
