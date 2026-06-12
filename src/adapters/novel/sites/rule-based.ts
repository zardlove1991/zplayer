/**
 * 规则驱动书源适配器
 *
 * 解释 NovelSourceRule JSON 配置，用 cheerio 解析 HTML，
 * 无需为每个书源写代码。
 */
import * as cheerio from 'cheerio'
import type { AnyNode } from 'domhandler'
import type { INovelAdapter, NovelBook, NovelCapabilities, NovelChapter, NovelSearchResult } from '../types'
import type { NovelSourceRule, SelectorRule } from '../rule-types'
import { fetchText } from '../utils'

export class RuleBasedAdapter implements INovelAdapter {
  readonly key: string
  readonly name: string
  readonly capabilities: NovelCapabilities

  constructor(private rule: NovelSourceRule) {
    this.key = rule.origin
      .replace(/^https?:\/\//, '')
      .replace(/[./]/g, '_')
      .replace(/_+$/, '')
    this.name = rule.name
    this.capabilities = {
      search: !!rule.search,
      detail: !!rule.catalogs,
      read: !!rule.content,
      rank: false,
    }
  }

  // ─── Search ────────────────────────────────────────────────

  async search(keyword: string): Promise<NovelSearchResult[]> {
    if (!this.rule.search) return []

    const { pathname, method, query, rules } = this.rule.search
    const url = this.buildUrl(pathname, query, keyword)

    let html: string
    if (method === 'post') {
      html = await this.fetchPost(url, query, keyword)
    }
    else {
      html = await fetchText(url)
    }

    if (!html) return []

    const $ = cheerio.load(html)
    const results: NovelSearchResult[] = []

    $(rules.wrapContainer.selector).each((_, el) => {
      const info = rules.infomation
      const $el = $(el)

      const href = this.extractAttr($el, info.pathname, 'href')
      if (!href) return

      results.push({
        site: this.key,
        bookId: this.resolvePath(href),
        title: this.extractText($el, info.bookName),
        author: this.extractText($el, info.author),
        coverUrl: this.extractImage($el, info.image),
        latestChapter: this.extractText($el, info.latestChapter),
        url: this.resolvePath(href),
      })
    })

    return results
  }

  // ─── Detail ────────────────────────────────────────────────

  async getBookDetail(bookId: string): Promise<NovelBook> {
    if (!this.rule.catalogs) throw new Error(`${this.name}: 不支持详情查询`)

    const { rules } = this.rule.catalogs
    const url = bookId.startsWith('http') ? bookId : `${this.rule.origin}${bookId}`
    const html = await fetchText(url)
    if (!html) throw new Error(`${this.name}: 获取详情页失败`)

    const $ = cheerio.load(html)

    const info = rules.infomation
    let coverUrl = info.image ? this.extractMetaOrEl($, info.image!) : ''
    if (coverUrl && !coverUrl.startsWith('http')) coverUrl = `${this.rule.origin}${coverUrl}`

    const chapters = await this.extractChapters($, url, rules)

    return {
      site: this.key,
      bookId,
      title: info.bookName ? this.extractMetaOrEl($, info.bookName) : '未知书名',
      author: info.author ? this.extractMetaOrEl($, info.author) : '未知作者',
      description: info.description ? this.extractMetaOrEl($, info.description) : undefined,
      coverUrl,
      tags: info.categories ? [this.extractMetaOrEl($, info.categories)].filter(Boolean) : [],
      sourceUrl: url,
      chapters,
    }
  }

  // ─── Content ───────────────────────────────────────────────

  async getChapterContent(_bookId: string, _chapterId: string, chapterUrl?: string): Promise<string> {
    if (!this.rule.content) throw new Error(`${this.name}: 不支持阅读`)
    if (!chapterUrl) throw new Error(`${this.name}: chapter URL is required`)

    return this.extractContentRecursive(chapterUrl, this.rule.content.rules)
  }

  // ─── Private helpers ───────────────────────────────────────

  private buildUrl(
    pathname: string,
    query: Record<string, string | { type: string }>,
    keyword: string,
  ): string {
    const base = this.rule.origin.replace(/\/+$/, '')
    const path = pathname.startsWith('/') ? pathname : `/${pathname}`
    const qs = Object.entries(query)
      .map(([k, v]) => {
        const val = typeof v === 'string' ? v : v.type === 'query' ? keyword : String(Date.now())
        return `${encodeURIComponent(k)}=${encodeURIComponent(val)}`
      })
      .join('&')
    return `${base}${path}?${qs}`
  }

  private async fetchPost(
    url: string,
    query: Record<string, string | { type: string }>,
    keyword: string,
  ): Promise<string> {
    const data: Record<string, string> = {}
    for (const [k, v] of Object.entries(query)) {
      data[k] = typeof v === 'string' ? v : v.type === 'query' ? keyword : String(Date.now())
    }
    // uni.request 会根据 Content-Type 自动序列化 data，不要手动编码
    return fetchText(url, {
      method: 'POST',
      data,
      headers: {
        'Content-Type': this.rule.search!.queryType === 'FormData'
          ? 'application/x-www-form-urlencoded'
          : 'application/json',
      },
    })
  }

  private extractText($parent: cheerio.Cheerio<AnyNode>, rule?: SelectorRule): string {
    if (!rule) return ''
    let $el = $parent.find(rule.selector)
    if (rule.nthchild !== undefined && $el.length > rule.nthchild)
      $el = $el.eq(rule.nthchild)
    let text = $el.text()?.trim() || ''
    text = this.applyHandler(text, rule)
    return text
  }

  private extractAttr($parent: cheerio.Cheerio<AnyNode>, rule: SelectorRule, attr: string): string {
    let $el = $parent.find(rule.selector)
    if (rule.nthchild !== undefined && $el.length > rule.nthchild)
      $el = $el.eq(rule.nthchild)
    let val = $el.attr(attr) || ''
    if (rule.subPath && val && !val.startsWith('http'))
      val = `${this.rule.origin}${val}`
    return val
  }

  private extractImage($parent: cheerio.Cheerio<AnyNode>, rule?: SelectorRule): string {
    if (!rule) return ''
    return this.extractAttr($parent, rule, rule.attr || 'src')
  }

  private extractMetaOrEl($: cheerio.CheerioAPI, rule: SelectorRule): string {
    const $el = $(rule.selector)
    if ($el.length === 0) return ''

    if (rule.type === 'element') {
      let val = rule.attr ? ($el.attr(rule.attr) || '') : ($el.text() || '')
      if (rule.subPath && val && !val.startsWith('http'))
        val = `${this.rule.origin}${val}`
      val = val.trim()
      return this.applyHandler(val, rule)
    }

    let val = $el.attr('content') || $el.text() || ''
    if (rule.subPath && val && !val.startsWith('http'))
      val = `${this.rule.origin}${val}`
    val = val.trim()
    return this.applyHandler(val, rule)
  }

  private applyHandler(text: string, rule: SelectorRule): string {
    if (!rule.handler) return text
    if (rule.handler.replace)
      return text.replace(new RegExp(rule.handler.replace, 'g'), rule.handler.replaceValue || '')
    return text
  }

  private resolvePath(href: string): string {
    if (!href) return ''
    if (href.startsWith('http')) return href
    return `${this.rule.origin}${href.startsWith('/') ? '' : '/'}${href}`
  }

  private async extractChapters(
    $: cheerio.CheerioAPI,
    currentUrl: string,
    rules: NonNullable<NovelSourceRule['catalogs']>['rules'],
    collected: NovelChapter[] = [],
    depth = 0,
  ): Promise<NovelChapter[]> {
    // 防止无限递归（最多 20 页目录）
    if (depth >= 20) return collected
    const { wrapContainer, pagination, redirect } = rules

    $(wrapContainer.selector).each((_i, el) => {
      const $el = $(el)
      const href = $el.attr('href') || ''
      const title = $el.text()?.trim() || ''
      if (!href || !title) return

      const fullUrl = redirect
        ? `${new URL(currentUrl).pathname}${href}`
        : this.resolvePath(href)

      if (!collected.some(c => c.url === fullUrl)) {
        collected.push({
          id: href.replace(/\.html$/, '').split('/').pop() || String(collected.length),
          title,
          url: fullUrl,
        })
      }
    })

    if (redirect) {
      const $redirect = $(redirect.selector)
      const redirectHref = $redirect.attr('href')
      if (redirectHref) {
        const nextUrl = `${this.rule.origin}${redirectHref}`
        const nextHtml = await fetchText(nextUrl)
        if (nextHtml) {
          const next$ = cheerio.load(nextHtml)
          return this.extractChapters(next$, nextUrl, rules, collected, depth + 1)
        }
      }
    }

    if (pagination) {
      const $next = $(pagination.selector).last()
      const nextPath = $next.attr('href')
      const nextText = $next.text()?.trim()
      if (nextPath && nextText === '下一页') {
        const nextUrl = pagination.fullpath
          ? `${this.rule.origin}${new URL(currentUrl).pathname}${nextPath}`
          : `${this.rule.origin}${nextPath}`
        const nextHtml = await fetchText(nextUrl)
        if (nextHtml) {
          const next$ = cheerio.load(nextHtml)
          return this.extractChapters(next$, nextUrl, rules, collected, depth + 1)
        }
      }
    }

    return collected
  }

  private async extractContentRecursive(
    url: string,
    rules: NonNullable<NovelSourceRule['content']>['rules'],
    depth = 0,
  ): Promise<string> {
    // 防止无限递归（最多 10 页拼接）
    if (depth >= 10) return ''
    const html = await fetchText(url)
    if (!html) throw new Error(`${this.name}: 获取正文失败`)

    const $ = cheerio.load(html)
    const { wrapContainer, pagination, lineBreak } = rules
    let text = ''

    if (lineBreak === 'br') {
      const $container = $(wrapContainer.selector)
      const modifiedHtml = $container.html()?.replace(/<br\s*\/?>/gi, '\n') || ''
      text = cheerio.load(modifiedHtml).text()
    }
    else {
      $(wrapContainer.selector).each((_, el) => {
        text += `${$(el).text()}\n`
      })
    }

    if (pagination) {
      const $next = $(pagination.selector).last()
      const nextPath = $next.attr('href') || ''
      const nextText = $next.text()?.trim()
      if (nextPath.startsWith('/') && nextText === '下一页') {
        const nextUrl = `${this.rule.origin}${nextPath}`
        const nextContent = await this.extractContentRecursive(nextUrl, rules, depth + 1)
        text += nextContent
      }
    }

    text = text.replace(/\n\s*\n/g, '\n')
    const lines = text.split(/\n/).map(l => l.trim()).filter(Boolean)

    if (this.rule.content?.handler?.replace) {
      for (const r of this.rule.content.handler.replace) {
        if (r.type === 'Array' && lines.length > r.value)
          lines.splice(r.value, 1)
      }
    }

    return lines.join('\n')
  }
}
