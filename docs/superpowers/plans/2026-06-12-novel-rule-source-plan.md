# 规则书源 + 换源 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现 JSON 规则驱动的小说书源系统 + 阅读器内换源功能

**Architecture:** 一个 `RuleBasedAdapter` 类解释 JSON 规则，用 cheerio 解析 HTML，每个规则书源注册为独立的 INovelAdapter 实例。换源功能填充阅读器已有 popup 骨架。

**Tech Stack:** cheerio、Vue 3 Composition API、Pinia、uni-app

**Spec:** `docs/superpowers/specs/2026-06-12-novel-rule-based-source-design.md`

---

### Task 1: 安装 cheerio 依赖

- [ ] **Step 1: 安装 cheerio**

```bash
pnpm add cheerio
```

- [ ] **Step 2: 验证安装**

```bash
pnpm type-check 2>&1 | tail -5
```

Expected: 无新增错误（已有的 definePage 等错误忽略）

- [ ] **Step 3: Commit**

```bash
git add package.json pnpm-lock.yaml
git commit -m "chore: add cheerio dependency for rule-based novel adapters"
```

---

### Task 2: 定义规则类型

**Files:**
- Create: `src/adapters/novel/rule-types.ts`

- [ ] **Step 1: 创建规则类型文件**

```ts
// src/adapters/novel/rule-types.ts
/**
 * 规则驱动书源的类型定义
 *
 * Schema 直接复用 eReader-master 的 source.ts 结构，
 * 保持兼容以降低移植成本。
 */

/** 单个选择器规则 */
export interface SelectorRule {
  /** CSS 选择器 */
  selector: string
  /** 要读取的属性（默认 text） */
  attr?: string
  /** 取第几个匹配（0-based） */
  nthchild?: number
  /** 结果是元素本身（而非 meta content） */
  type?: 'element'
  /** 需要拼接 origin 前缀 */
  subPath?: boolean
  /** 文本后处理 */
  handler?: {
    replace?: string
    replaceValue?: string
  }
}

/** 搜索规则 */
export interface SearchRule {
  pathname: string
  method: 'get' | 'post'
  /** POST 时用 FormData 格式 */
  queryType?: 'FormData'
  /** 查询参数，值可以是 string 或 { type: 'query' | 'date' } */
  query: Record<string, string | { type: string }>
  rules: {
    wrapContainer: { selector: string }
    infomation: {
      image?: SelectorRule
      bookName: SelectorRule
      author: SelectorRule
      pathname: SelectorRule
      categories?: SelectorRule
      latestChapter?: SelectorRule
    }
  }
}

/** 目录规则 */
export interface CatalogRule {
  rules: {
    /** 分页目录（"下一页"按钮） */
    pagination?: { selector: string; fullpath?: boolean }
    /** 重定向（某些站点详情页会跳转） */
    redirect?: SelectorRule
    wrapContainer: { selector: string }
    infomation: {
      bookName?: SelectorRule
      author?: SelectorRule
      image?: SelectorRule
      categories?: SelectorRule
      latestChapter?: SelectorRule
      latestUpdateTime?: SelectorRule
      description?: SelectorRule
    }
  }
}

/** 正文规则 */
export interface ContentRule {
  rules: {
    wrapContainer: { selector: string }
    titleContainer?: { selector: string }
    /** 多页拼接（"下一页"） */
    pagination?: { selector: string }
    /** 换行模式：br 表示把 <br> 转 \n */
    lineBreak?: 'br'
  }
  handler?: {
    replace?: Array<{ type: string; value: number }>
  }
}

/** 一条完整的书源规则 */
export interface NovelSourceRule {
  /** 书源名称 */
  name: string
  /** 站点根 URL */
  origin: string
  /** 搜索规则（不提供则 capabilities.search = false） */
  search?: SearchRule
  /** 目录规则（不提供则 capabilities.detail = false） */
  catalogs?: CatalogRule
  /** 正文规则（不提供则 capabilities.read = false） */
  content?: ContentRule
}
```

- [ ] **Step 2: 验证类型无误**

```bash
pnpm type-check 2>&1 | grep "rule-types" || echo "No errors in rule-types"
```

Expected: "No errors in rule-types"

- [ ] **Step 3: Commit**

```bash
git add src/adapters/novel/rule-types.ts
git commit -m "feat(novel): add NovelSourceRule types for rule-based adapters"
```

---

### Task 3: 实现 RuleBasedAdapter

**Files:**
- Create: `src/adapters/novel/sites/rule-based.ts`

- [ ] **Step 1: 创建 RuleBasedAdapter**

```ts
// src/adapters/novel/sites/rule-based.ts
/**
 * 规则驱动书源适配器
 *
 * 解释 NovelSourceRule JSON 配置，用 cheerio 解析 HTML，
 * 无需为每个书源写代码。
 */
import * as cheerio from 'cheerio'
import type { INovelAdapter, NovelBook, NovelCapabilities, NovelChapter, NovelSearchResult } from '../types'
import type { NovelSourceRule, SelectorRule } from '../rule-types'
import { fetchText } from '../utils'

export class RuleBasedAdapter implements INovelAdapter {
  readonly key: string
  readonly name: string
  readonly capabilities: NovelCapabilities

  constructor(private rule: NovelSourceRule) {
    // key 用 origin 的域名，去点去斜杠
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

    // 提取元信息
    const info = rules.infomation
    let coverUrl = info.image ? this.extractMetaOrEl($, info.image) : ''
    if (coverUrl && !coverUrl.startsWith('http')) coverUrl = `${this.rule.origin}${coverUrl}`

    // 递归提取章节（处理分页 + 重定向）
    const chapters = await this.extractChapters($, url, rules)

    return {
      site: this.key,
      bookId,
      title: info.bookName ? this.extractMetaOrEl($, info.bookName) : '未知书名',
      author: info.author ? this.extractMetaOrEl($, info.author) : '未知作者',
      description: info.description ? this.extractMetaOrEl($, info.description) : undefined,
      coverUrl,
      tags: info.categories ? [this.extractMetaOrEl($, info.categories)] : [],
      sourceUrl: url,
      chapters,
    }
  }

  // ─── Content ───────────────────────────────────────────────

  async getChapterContent(_bookId: string, _chapterId: string, chapterUrl?: string): Promise<string> {
    if (!this.rule.content) throw new Error(`${this.name}: 不支持阅读`)
    if (!chapterUrl) throw new Error(`${this.name}: chapter URL is required`)

    const { rules } = this.rule.content
    const result = await this.extractContentRecursive(chapterUrl, rules)
    return result
  }

  // ─── Private helpers ───────────────────────────────────────

  /** 构建搜索 URL */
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

  /** POST 搜索 */
  private async fetchPost(
    url: string,
    query: Record<string, string | { type: string }>,
    keyword: string,
  ): Promise<string> {
    const data: Record<string, string> = {}
    for (const [k, v] of Object.entries(query)) {
      data[k] = typeof v === 'string' ? v : v.type === 'query' ? keyword : String(Date.now())
    }
    return fetchText(url, {
      method: 'POST',
      data: this.rule.search!.queryType === 'FormData' ? data : JSON.stringify(data),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
  }

  /** 从选择器提取文本 */
  private extractText($parent: cheerio.Cheerio<cheerio.Element>, rule: SelectorRule): string {
    let $el = $parent.find(rule.selector)
    if (rule.nthchild !== undefined && $el.length > rule.nthchild)
      $el = $el.eq(rule.nthchild)
    let text = $el.text()?.trim() || ''
    text = this.applyHandler(text, rule)
    return text
  }

  /** 从选择器提取属性（图片、链接等） */
  private extractAttr($parent: cheerio.Cheerio<cheerio.Element>, rule: SelectorRule, attr: string): string {
    let $el = $parent.find(rule.selector)
    if (rule.nthchild !== undefined && $el.length > rule.nthchild)
      $el = $el.eq(rule.nthchild)
    let val = $el.attr(attr) || ''
    if (rule.subPath && val && !val.startsWith('http'))
      val = `${this.rule.origin}${val}`
    return val
  }

  /** 从选择器提取图片 */
  private extractImage($parent: cheerio.Cheerio<cheerio.Element>, rule?: SelectorRule): string {
    if (!rule) return ''
    return this.extractAttr($parent, rule, rule.attr || 'src')
  }

  /** 提取 meta 标签或元素文本（catalog 详情用） */
  private extractMetaOrEl($: cheerio.CheerioAPI, rule: SelectorRule): string {
    const $el = $(rule.selector)
    if ($el.length === 0) return ''

    if (rule.type === 'element') {
      let val = rule.attr ? $el.attr(rule.attr) || '' : $el.text() || ''
      if (rule.subPath && val && !val.startsWith('http'))
        val = `${this.rule.origin}${val}`
      val = val.trim()
      return this.applyHandler(val, rule)
    }

    // 默认取 meta content 属性
    let val = $el.attr('content') || $el.text() || ''
    if (rule.subPath && val && !val.startsWith('http'))
      val = `${this.rule.origin}${val}`
    val = val.trim()
    return this.applyHandler(val, rule)
  }

  /** 应用 handler 后处理 */
  private applyHandler(text: string, rule: SelectorRule): string {
    if (!rule.handler) return text
    if (rule.handler.replace)
      return text.replace(new RegExp(rule.handler.replace, 'g'), rule.handler.replaceValue || '')
    return text
  }

  /** 路径解析：相对路径 → 绝对路径 */
  private resolvePath(href: string): string {
    if (!href) return ''
    if (href.startsWith('http')) return href
    return `${this.rule.origin}${href.startsWith('/') ? '' : '/'}${href}`
  }

  /** 递归提取章节列表（处理分页 + 重定向） */
  private async extractChapters(
    $: cheerio.CheerioAPI,
    currentUrl: string,
    rules: NonNullable<NovelSourceRule['catalogs']>['rules'],
    collected: NovelChapter[] = [],
  ): Promise<NovelChapter[]> {
    const { wrapContainer, pagination, redirect } = rules

    // 提取当前页章节
    $(wrapContainer.selector).each((i, el) => {
      const $el = $(el)
      const href = $el.attr('href') || ''
      const title = $el.text()?.trim() || ''
      if (!href || !title) return

      const fullUrl = redirect
        ? `${new URL(currentUrl).pathname}${href}`
        : this.resolvePath(href)

      // 去重
      if (!collected.some(c => c.url === fullUrl)) {
        collected.push({
          id: href.replace(/\.html$/, '').split('/').pop() || String(collected.length),
          title,
          url: fullUrl,
        })
      }
    })

    // 处理重定向（某些站点需要先跳到真正的目录页）
    if (redirect) {
      const $redirect = $(redirect.selector)
      const redirectHref = $redirect.attr('href')
      if (redirectHref) {
        const nextUrl = `${this.rule.origin}${redirectHref}`
        const nextHtml = await fetchText(nextUrl)
        if (nextHtml) {
          const next$ = cheerio.load(nextHtml)
          return this.extractChapters(next$, nextUrl, rules, collected)
        }
      }
    }

    // 处理分页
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
          return this.extractChapters(next$, nextUrl, rules, collected)
        }
      }
    }

    return collected
  }

  /** 递归提取正文（处理多页拼接） */
  private async extractContentRecursive(
    url: string,
    rules: NonNullable<NovelSourceRule['content']>['rules'],
  ): Promise<string> {
    const html = await fetchText(url)
    if (!html) throw new Error(`${this.name}: 获取正文失败`)

    const $ = cheerio.load(html)
    const { wrapContainer, titleContainer, pagination, lineBreak } = rules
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

    // 多页拼接
    if (pagination) {
      const $next = $(pagination.selector).last()
      const nextPath = $next.attr('href') || ''
      const nextText = $next.text()?.trim()
      if (nextPath.startsWith('/') && nextText === '下一页') {
        const nextUrl = `${this.rule.origin}${nextPath}`
        const nextContent = await this.extractContentRecursive(nextUrl, rules)
        text += nextContent
      }
    }

    // 后处理
    text = text.replace(/\n\s*\n/g, '\n')
    const lines = text.split(/\n/).map(l => l.trim()).filter(Boolean)

    // handler: 数组删除（去掉开头的广告行）
    if (this.rule.content?.handler?.replace) {
      for (const r of this.rule.content.handler.replace) {
        if (r.type === 'Array' && lines.length > r.value)
          lines.splice(r.value, 1)
      }
    }

    return lines.join('\n')
  }
}
```

- [ ] **Step 2: 验证编译**

```bash
pnpm type-check 2>&1 | grep "rule-based" || echo "No errors in rule-based"
```

Expected: "No errors in rule-based"

- [ ] **Step 3: Commit**

```bash
git add src/adapters/novel/sites/rule-based.ts
git commit -m "feat(novel): implement RuleBasedAdapter with cheerio"
```

---

### Task 4: 移植 eReader 内置规则

**Files:**
- Create: `src/adapters/novel/rules/index.ts`
- Create: `src/adapters/novel/rules/biqubao.ts`
- Create: `src/adapters/novel/rules/dingdian.ts`
- Create: `src/adapters/novel/rules/tangsanshu.ts`

- [ ] **Step 1: 创建笔趣E规则**

从 eReader 的 `source.ts` 移植 `笔趣E` 书源：

```ts
// src/adapters/novel/rules/biqubao.ts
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
```

- [ ] **Step 2: 创建顶点小说规则**

```ts
// src/adapters/novel/rules/dingdian.ts
import type { NovelSourceRule } from '../rule-types'

const rule: NovelSourceRule = {
  name: '顶点小说',
  origin: 'https://www.dingdian911.com',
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
```

- [ ] **Step 3: 创建唐三中文网规则**

```ts
// src/adapters/novel/rules/tangsanshu.ts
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
```

- [ ] **Step 4: 创建汇总导出**

```ts
// src/adapters/novel/rules/index.ts
import type { NovelSourceRule } from '../rule-types'
import biqubao from './biqubao'
import dingdian from './dingdian'
import tangsanshu from './tangsanshu'

/** 内置规则书源列表 */
export const builtInRules: NovelSourceRule[] = [
  biqubao,
  dingdian,
  tangsanshu,
]
```

- [ ] **Step 5: Commit**

```bash
git add src/adapters/novel/rules/
git commit -m "feat(novel): add built-in rule sources (biqubao, dingdian, tangsanshu)"
```

---

### Task 5: 创建规则书源 Store

**Files:**
- Create: `src/stores/novel-source.ts`

- [ ] **Step 1: 创建 store**

```ts
// src/stores/novel-source.ts
/**
 * 规则书源 Store
 *
 * 管理 JSON 规则书源：内置 + 用户导入。
 * 持久化到 localStorage。
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { NovelSourceRule } from '@/adapters/novel/rule-types'
import { builtInRules } from '@/adapters/novel/rules'

export const useNovelSourceStore = defineStore('novel-source', () => {
  /** 用户自定义规则（持久化） */
  const customRules = ref<NovelSourceRule[]>([])

  /** 所有规则 = 内置 + 用户自定义 */
  const allRules = computed<NovelSourceRule[]>(() => [
    ...builtInRules,
    ...customRules.value,
  ])

  /** 规则总数 */
  const ruleCount = computed(() => allRules.value.length)

  /** 导入规则（JSON 字符串 → 解析 → 合并） */
  function importRules(json: string): number {
    const parsed = JSON.parse(json)
    const rules: NovelSourceRule[] = Array.isArray(parsed) ? parsed : [parsed]
    let added = 0
    for (const rule of rules) {
      if (!rule.name || !rule.origin) continue
      // 去重：按 origin 判断
      if (customRules.value.some(r => r.origin === rule.origin)) continue
      if (builtInRules.some(r => r.origin === rule.origin)) continue
      customRules.value.push(rule)
      added++
    }
    return added
  }

  /** 删除用户自定义规则 */
  function removeRule(origin: string) {
    const idx = customRules.value.findIndex(r => r.origin === origin)
    if (idx > -1) customRules.value.splice(idx, 1)
  }

  /** 导出用户自定义规则 */
  function exportRules(): string {
    return JSON.stringify(customRules.value, null, 2)
  }

  return {
    customRules,
    allRules,
    ruleCount,
    importRules,
    removeRule,
    exportRules,
  }
}, {
  persist: true,
})
```

- [ ] **Step 2: 验证编译**

```bash
pnpm type-check 2>&1 | grep "novel-source" || echo "No errors in novel-source"
```

- [ ] **Step 3: Commit**

```bash
git add src/stores/novel-source.ts
git commit -m "feat(novel): add novel-source store for rule management"
```

---

### Task 6: 注册到 factory

**Files:**
- Modify: `src/adapters/novel/factory.ts`

- [ ] **Step 1: 修改 factory.ts，注册规则书源**

在现有的硬编码 adapter 注册之后，添加规则书源注册。修改 `factory.ts`：

在文件顶部 import 后面添加：

```ts
import { RuleBasedAdapter } from './sites/rule-based'
import { builtInRules } from './rules'
```

在 `register(new QuarkRankAdapter())` 之后、`// ─── public helpers` 之前添加：

```ts
// ─── 规则书源注册（从 store 延迟到首次调用时懒加载） ─────

let _ruleAdaptersRegistered = false

function ensureRuleAdapters() {
  if (_ruleAdaptersRegistered) return
  _ruleAdaptersRegistered = true

  // 内置规则
  for (const rule of builtInRules) {
    try {
      register(new RuleBasedAdapter(rule))
    }
    catch (e) {
      console.warn(`注册规则书源 ${rule.name} 失败:`, e)
    }
  }

  // 用户自定义规则（store 可能还没初始化，try-catch 保护）
  try {
    const { useNovelSourceStore } = await import('@/stores/novel-source') as any
    const store = useNovelSourceStore()
    for (const rule of store.customRules) {
      try {
        register(new RuleBasedAdapter(rule))
      }
      catch (e) {
        console.warn(`注册自定义书源 ${rule.name} 失败:`, e)
      }
    }
  }
  catch {}
}
```

> **注意：** 因为 factory.ts 顶层不能是 async，而 store 的首次加载可能需要 Pinia ready，所以改用同步模式。把 `ensureRuleAdapters` 改成纯同步：

```ts
function ensureRuleAdapters() {
  if (_ruleAdaptersRegistered) return
  _ruleAdaptersRegistered = true

  for (const rule of builtInRules) {
    try {
      register(new RuleBasedAdapter(rule))
    }
    catch {}
  }

  // 用户自定义规则：直接从 storage 读取，不依赖 store 初始化
  try {
    const raw = uni.getStorageSync('novel-source')
    if (raw) {
      const parsed = JSON.parse(raw)
      const customRules: NovelSourceRule[] = parsed?.customRules || []
      for (const rule of customRules) {
        try { register(new RuleBasedAdapter(rule)) } catch {}
      }
    }
  }
  catch {}
}
```

在 `getNovelAdapter`、`getAllNovelAdapters`、`getAllNovelSites`、`getSearchableNovelAdapters`、`getRankableNovelAdapters` 每个函数的 return 语句之前加一行 `ensureRuleAdapters()` 调用。

- [ ] **Step 2: 验证编译**

```bash
pnpm type-check 2>&1 | grep "factory" || echo "No errors in factory"
```

- [ ] **Step 3: Commit**

```bash
git add src/adapters/novel/factory.ts
git commit -m "feat(novel): register rule-based adapters in factory"
```

---

### Task 7: 填充阅读器换源 popup

**Files:**
- Modify: `src/pages-sub/novel-reader/index.vue`

- [ ] **Step 1: 添加换源数据和方法**

在 `showSourceSwitch = ref(false)` 附近添加：

```ts
import { aggregatedSearch, type MergedSearchResult } from '@/composables/useNovel'

// ─── Source switching ──────────────────────────────────────

const sourceResults = ref<MergedSearchResult | null>(null)
const sourceSearching = ref(false)

/** 传入的 sources 列表（从搜索页进入时可用） */
const passedSources = ref<NovelSearchResult[]>([])

/** 加载传入的 sources 或按需搜索 */
async function loadSources() {
  if (passedSources.value.length > 0) return // 已有数据

  sourceSearching.value = true
  try {
    const title = book.value?.title || ''
    const author = book.value?.author || ''
    const keyword = author ? `${title} ${author}` : title
    const { results } = await aggregatedSearch(keyword)
    // 找到匹配的
    const match = results.find(r =>
      r.title === title && normalize(r.author) === normalize(author),
    )
    sourceResults.value = match || null
  }
  catch {}
  finally {
    sourceSearching.value = false
  }
}

function normalize(s: string): string {
  return (s || '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/** 切换到新源 */
async function switchSource(newSite: string, newBookId: string) {
  showSourceSwitch.value = false
  showMenu.value = false

  // 用新源拉目录
  try {
    uni.showLoading({ title: '切换中...' })
    const newBook = await getNovelBookDetail(newSite, newBookId)
    if (!newBook.chapters.length) {
      uni.showToast({ title: '该源无章节', icon: 'none' })
      return
    }

    // 按标题匹配当前章节
    const currentTitle = book.value?.chapters[currentChapterIndex.value]?.title || ''
    let targetIdx = newBook.chapters.findIndex(
      c => normalize(c.title) === normalize(currentTitle),
    )
    if (targetIdx === -1) {
      // 模糊匹配
      targetIdx = newBook.chapters.findIndex(
        c => normalize(c.title).includes(normalize(currentTitle))
          || normalize(currentTitle).includes(normalize(c.title)),
      )
    }
    if (targetIdx === -1) targetIdx = 0

    // 更新状态
    site.value = newSite
    bookId.value = newBookId
    book.value = newBook
    chapterCache.clear()
    await loadChapter(targetIdx, 0)
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || '切换失败', icon: 'none' })
  }
  finally {
    uni.hideLoading()
  }
}
```

- [ ] **Step 2: 修改 loadBook 从 URL 参数读取 sources**

在 `loadBook()` 函数里，`startPageIndex.value = ...` 之后加：

```ts
// 读取传入的 sources
try {
  const sourcesJson = opts?.sources
  if (sourcesJson) passedSources.value = JSON.parse(decodeURIComponent(sourcesJson))
} catch {}
```

- [ ] **Step 3: 修改 showSourceSwitch watcher 加载源列表**

在 `showSourceSwitch` 的 `ref(false)` 之后添加：

```ts
watch(showSourceSwitch, async (show) => {
  if (show) await loadSources()
})
```

需要添加 import：`import type { NovelSearchResult } from '@/adapters/novel/types'`

- [ ] **Step 4: 替换换源 popup 模板**

找到 `<!-- ═══ Source switch placeholder ═══ -->` 注释，替换整个 `wd-popup` 内容：

```vue
<!-- ═══ Source switch ═══ -->
<wd-popup v-model="showSourceSwitch" position="center" :close-on-click-overlay="true" custom-style="border-radius: 24rpx; width: 80vw;">
  <view class="source-dialog" :style="{ backgroundColor: currentTheme.menuBg }">
    <text class="source-title" :style="{ color: currentTheme.menuText }">换源</text>

    <!-- Loading -->
    <view v-if="sourceSearching" class="source-loading">
      <wd-loading />
      <text :style="{ color: currentTheme.text, marginTop: '16rpx' }">搜索其他源...</text>
    </view>

    <!-- 有结果 -->
    <view v-else-if="sourceResults" class="source-list">
      <view class="source-current">
        <text :style="{ color: currentTheme.menuText }">当前：{{ sourceResults.preferredSite }}</text>
      </view>
      <view
        v-for="src in sourceResults.sources"
        :key="src.site + src.bookId"
        class="source-item"
        :class="{ 'source-item-active': src.site === site }"
        @tap="src.site !== site && switchSource(src.site, src.bookId)"
      >
        <text :style="{ color: src.site === site ? '#e8a838' : currentTheme.menuText }">
          {{ src.site }}
        </text>
        <text v-if="src.site === site" class="source-check">✓</text>
      </view>
    </view>

    <!-- 有传入 sources -->
    <view v-else-if="passedSources.length" class="source-list">
      <view
        v-for="src in passedSources"
        :key="src.site + src.bookId"
        class="source-item"
        :class="{ 'source-item-active': src.site === site }"
        @tap="src.site !== site && switchSource(src.site, src.bookId)"
      >
        <text :style="{ color: src.site === site ? '#e8a838' : currentTheme.menuText }">
          {{ src.site }}
        </text>
        <text v-if="src.site === site" class="source-check">✓</text>
      </view>
    </view>

    <!-- 无结果 -->
    <view v-else class="source-empty">
      <text :style="{ color: currentTheme.text }">未找到其他书源</text>
    </view>

    <view class="source-footer">
      <view class="source-close-btn" @tap="showSourceSwitch = false">
        <text :style="{ color: currentTheme.menuText }">关闭</text>
      </view>
    </view>
  </view>
</wd-popup>
```

- [ ] **Step 5: 添加换源 popup 样式**

在 `<style>` 块末尾、`</style>` 之前添加：

```scss
/* Source switch dialog */
.source-dialog {
  padding: 32rpx;
  max-height: 70vh;
  display: flex;
  flex-direction: column;
}

.source-title {
  font-size: 32rpx;
  font-weight: 600;
  margin-bottom: 24rpx;
}

.source-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40rpx 0;
}

.source-list {
  flex: 1;
  overflow-y: auto;
}

.source-current {
  padding: 12rpx 0;
  margin-bottom: 12rpx;
  border-bottom: 1rpx solid rgba(128, 128, 128, 0.2);
  font-size: 24rpx;
}

.source-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 16rpx;
  border-bottom: 1rpx solid rgba(128, 128, 128, 0.1);
  font-size: 28rpx;

  &:active { opacity: 0.7; }
}

.source-item-active {
  opacity: 0.7;
}

.source-check {
  color: #e8a838;
  font-size: 28rpx;
}

.source-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40rpx 0;
  font-size: 26rpx;
}

.source-footer {
  margin-top: 24rpx;
  display: flex;
  justify-content: center;
}

.source-close-btn {
  padding: 16rpx 48rpx;
  border: 1rpx solid rgba(128, 128, 128, 0.3);
  border-radius: 24rpx;
}
```

- [ ] **Step 6: Commit**

```bash
git add src/pages-sub/novel-reader/index.vue
git commit -m "feat(novel-reader): implement source switching popup"
```

---

### Task 8: 在搜索页传入 sources 到阅读器

**Files:**
- Modify: `src/pages-sub/novel-search/index.vue`（或详情页跳转到阅读器的地方）

找到从搜索页/详情页跳转到阅读器的代码，在 URL 里加上 `sources` 参数。

- [ ] **Step 1: 修改详情页跳转**

在 `src/pages-sub/novel-detail/index.vue` 中找到跳转到阅读器的 `uni.navigateTo` 调用，确认跳转逻辑不需要改动（阅读器的换源是独立的，按需搜索）。

> 实际上阅读器会按需搜索，不需要从详情页传入 sources。跳过此步。

- [ ] **Step 2: Commit（如有改动）**

---

### Task 9: 更新 auto-imports 和验证

- [ ] **Step 1: 触发 auto-import 重新生成**

```bash
pnpm dev 2>&1 &
sleep 5 && kill %1
```

这会让 unplugin-auto-import 重新扫描 `src/stores/` 目录，把 `useNovelSourceStore` 加入 `auto-imports.d.ts`。

- [ ] **Step 2: 完整类型检查**

```bash
pnpm type-check 2>&1 | grep -v "definePage\|yingbing-video\|source-edit\|VLS_ctx\|renderScript\|removeItem"
```

Expected: 无新增错误

- [ ] **Step 3: 更新 CLAUDE.md**

在 CLAUDE.md 的「小说模块」章节中补充规则书源相关说明。

- [ ] **Step 4: 最终 Commit**

```bash
git add -A
git commit -m "feat(novel): rule-based book sources + source switching in reader

- Add RuleBasedAdapter with cheerio HTML parsing
- Port 3 built-in rule sources from eReader (biqubao, dingdian, tangsanshu)
- Add novel-source store for rule management (persist + import/export)
- Register rule adapters in factory with lazy initialization
- Implement source switching popup in reader with chapter title matching
- Bookmarks already implemented, no changes needed"
```

---

## 自检

**Spec 覆盖：**
- ✅ 规则驱动书源：Task 1-6
- ✅ 换源：Task 7
- ✅ 书签：确认已有（Task 7 不改书签）
- ✅ 规则管理 store：Task 5
- ✅ cheerio 解析：Task 1 + 3
- ✅ 章节映射：Task 7 `switchSource`

**Placeholder 扫描：** 无 TBD/TODO

**类型一致性：** `NovelSourceRule` 在 Task 2 定义，Task 3-5 一致使用；`MergedSearchResult` 来自现有 `useNovel.ts`

**遗漏检查：** Task 8（搜索页传 sources）实际不需要，因为阅读器按需搜索已覆盖从书架进入的场景
