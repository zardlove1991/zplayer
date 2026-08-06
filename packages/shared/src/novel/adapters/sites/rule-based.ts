/**
 * 规则驱动书源适配器
 *
 * 解释 NovelSourceRule JSON 配置，用 node-html-parser 解析 HTML，
 * 无需为每个书源写代码。
 */
import { parse } from 'node-html-parser'
import type { HTMLElement } from 'node-html-parser'
import type { INovelAdapter, NovelBook, NovelCapabilities, NovelChapter, NovelSearchResult } from '../types'
import type { NovelSourceRule, SelectorRule } from '../rule-types'
import { fetchText, sanitizeDescription } from '../utils'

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
      category: false,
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

    const root = parse(html)
    const results: NovelSearchResult[] = []

    const wrapEls = root.querySelectorAll(rules.wrapContainer.selector)
    for (const el of wrapEls) {
      const info = rules.infomation

      const href = this.extractAttr(el, info.pathname, 'href')
      if (!href) continue

      results.push({
        site: this.key,
        bookId: this.resolvePath(href),
        title: this.extractText(el, info.bookName),
        author: this.extractText(el, info.author),
        coverUrl: this.extractImage(el, info.image),
        latestChapter: this.extractText(el, info.latestChapter),
        url: this.resolvePath(href),
      })
    }

    return results
  }

  // ─── Detail ────────────────────────────────────────────────

  async getBookDetail(bookId: string): Promise<NovelBook> {
    if (!this.rule.catalogs) throw new Error(`${this.name}: 不支持详情查询`)

    const { rules } = this.rule.catalogs
    const url = bookId.startsWith('http') ? bookId : `${this.rule.origin}${bookId}`
    const html = await fetchText(url)
    if (!html) throw new Error(`${this.name}: 获取详情页失败`)

    const root = parse(html)

    const info = rules.infomation
    let coverUrl = info.image ? this.extractMetaOrEl(root, info.image!) : ''
    if (coverUrl && !coverUrl.startsWith('http')) coverUrl = `${this.rule.origin}${coverUrl}`

    const chapters = await this.extractChapters(root, url, rules)

    return {
      site: this.key,
      bookId,
      title: info.bookName ? this.extractMetaOrEl(root, info.bookName) : '未知书名',
      author: info.author ? this.extractMetaOrEl(root, info.author) : '未知作者',
      description: info.description ? sanitizeDescription(this.extractMetaOrEl(root, info.description)) : undefined,
      coverUrl,
      tags: info.categories ? [this.extractMetaOrEl(root, info.categories)].filter(Boolean) : [],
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
    const headers: Record<string, string> = {
      'Content-Type': this.rule.search!.queryType === 'FormData'
        ? 'application/x-www-form-urlencoded'
        : 'application/json',
    }
    // GBK 源：通过自定义头提示主进程 iconv-lite 重编码 POST body
    if (this.rule.charset === 'gbk') {
      headers['X-Target-Charset'] = 'gbk'
    }
    return fetchText(url, {
      method: 'POST',
      data,
      headers,
    })
  }

  private extractText(parent: HTMLElement, rule?: SelectorRule): string {
    if (!rule) return ''
    let el = parent.querySelector(rule.selector)
    if (rule.nthchild !== undefined) {
      const all = parent.querySelectorAll(rule.selector)
      if (all.length > rule.nthchild)
        el = all[rule.nthchild]
    }
    let text = el?.textContent?.trim() || ''
    text = this.applyHandler(text, rule)
    return text
  }

  private extractAttr(parent: HTMLElement, rule: SelectorRule, attr: string): string {
    let el = parent.querySelector(rule.selector)
    if (rule.nthchild !== undefined) {
      const all = parent.querySelectorAll(rule.selector)
      if (all.length > rule.nthchild)
        el = all[rule.nthchild]
    }
    let val = el?.getAttribute(attr) || ''
    if (rule.subPath && val && !val.startsWith('http'))
      val = `${this.rule.origin}${val}`
    return val
  }

  private extractImage(parent: HTMLElement, rule?: SelectorRule): string {
    if (!rule) return ''
    return this.extractAttr(parent, rule, rule.attr || 'src')
  }

  private extractMetaOrEl(root: HTMLElement, rule: SelectorRule): string {
    const el = root.querySelector(rule.selector)
    if (!el) return ''

    if (rule.type === 'element') {
      let val = rule.attr ? (el.getAttribute(rule.attr) || '') : (el.textContent || '')
      val = this.resolveUrl(val, rule.subPath)
      val = val.trim()
      return this.applyHandler(val, rule)
    }

    // meta 标签优先取 content 属性
    let val = el.getAttribute('content') || el.textContent || ''
    val = this.resolveUrl(val, rule.subPath)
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
    if (href.startsWith('//')) return `https:${href}`
    return `${this.rule.origin}${href.startsWith('/') ? '' : '/'}${href}`
  }

  /** 统一 URL 拼接：处理绝对 URL、协议相对 URL (//host/...)、站内相对路径 */
  private resolveUrl(val: string, subPath?: boolean): string {
    if (!val || !subPath) return val
    if (val.startsWith('http')) return val
    // 协议相对 URL（//www.fsshu.com/...）：镜像站 OG meta 常出现跨域 URL
    if (val.startsWith('//')) return `https:${val}`
    return `${this.rule.origin}${val.startsWith('/') ? '' : '/'}${val}`
  }

  private async extractChapters(
    root: HTMLElement,
    currentUrl: string,
    rules: NonNullable<NovelSourceRule['catalogs']>['rules'],
    collected: NovelChapter[] = [],
    depth = 0,
  ): Promise<NovelChapter[]> {
    // 防止无限递归（最多 20 页目录）
    if (depth >= 20) return collected
    const { wrapContainer, pagination, redirect } = rules

    const wrapEls = root.querySelectorAll(wrapContainer.selector)
    for (const el of wrapEls) {
      const href = el.getAttribute('href') || ''
      const title = el.textContent?.trim() || ''
      if (!href || !title) continue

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
    }

    if (redirect) {
      const redirectEl = root.querySelector(redirect.selector)
      const redirectHref = redirectEl?.getAttribute('href')
      if (redirectHref) {
        const nextUrl = `${this.rule.origin}${redirectHref}`
        const nextHtml = await fetchText(nextUrl)
        if (nextHtml) {
          const nextRoot = parse(nextHtml)
          return this.extractChapters(nextRoot, nextUrl, rules, collected, depth + 1)
        }
      }
    }

    if (pagination) {
      const nextEls = root.querySelectorAll(pagination.selector)
      const $next = nextEls[nextEls.length - 1]
      const nextPath = $next?.getAttribute('href') || ''
      const nextText = $next?.textContent?.trim() || ''
      if (nextPath && nextText === '下一页') {
        const nextUrl = pagination.fullpath
          ? `${this.rule.origin}${new URL(currentUrl).pathname}${nextPath}`
          : `${this.rule.origin}${nextPath}`
        const nextHtml = await fetchText(nextUrl)
        if (nextHtml) {
          const nextRoot = parse(nextHtml)
          return this.extractChapters(nextRoot, nextUrl, rules, collected, depth + 1)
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

    const root = parse(html)
    const { wrapContainer, pagination, lineBreak } = rules
    let text = ''

    if (lineBreak === 'br') {
      const container = root.querySelector(wrapContainer.selector)
      const innerHtml = container?.innerHTML || ''
      // 将 <br> 替换为换行，然后提取纯文本
      const modifiedHtml = innerHtml.replace(/<br\s*\/?>/gi, '\n')
      text = parse(modifiedHtml).textContent || ''
    }
    else {
      const els = root.querySelectorAll(wrapContainer.selector)
      for (const el of els) {
        text += `${el.textContent}\n`
      }
    }

    if (pagination) {
      const nextEls = root.querySelectorAll(pagination.selector)
      const $next = nextEls[nextEls.length - 1]
      const nextPath = $next?.getAttribute('href') || ''
      const nextText = $next?.textContent?.trim() || ''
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
