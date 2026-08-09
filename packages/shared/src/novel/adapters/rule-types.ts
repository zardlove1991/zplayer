/**
 * 规则驱动书源的类型定义
 *
 * Schema 复用 eReader-master 的 source.ts 结构（保持兼容），
 * 并扩展 so-novel 风格的字段：filterTxt / filterTag / paragraphTag /
 * catalog urlTemplate + idRegex / select 下拉分页 / qsbs base64 解码等。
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
  /** 搜索请求 Cookie（so-novel search.cookies 格式：{k: v, ...} 字符串） */
  cookies?: string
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
    /**
     * 分页目录：
     *  - "下一页"按钮（文本为"下一页"，href 指向下一页）
     *  - select/option 下拉菜单（so-novel 目录分页常见模式）：
     *    匹配到的 option 元素会收集 value/href 作为全部分页 URL 一次性抓取
     */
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
      /** 最新章链接（so-novel book.latestChapterUrl），取 href 属性 */
      latestChapterUrl?: SelectorRule
      latestUpdateTime?: SelectorRule
      description?: SelectorRule
    }
  }
  /**
   * 目录页 URL 模板（so-novel toc.url / toc.baseUri）。
   * `%s` 会被 bookId 替换；bookId 是完整 URL 时，先用 idRegex
   * 提取 id，没有 idRegex 则取最后一段路径（如 .../book/123/ → 123）。
   * 不提供时目录与详情共用 bookId 页面。
   */
  urlTemplate?: string
  /**
   * 从完整 book URL 提取 id 的正则（so-novel book.url），
   * 仅当提供 urlTemplate 时生效；取第一个捕获组。
   * 例：book/(\d+) 从 https://host/book/123/ 提取 123
   */
  idRegex?: string
}

/** 正文规则 */
export interface ContentRule {
  rules: {
    wrapContainer: { selector: string }
    titleContainer?: { selector: string }
    /** 多页拼接（"下一页"） */
    pagination?: { selector: string }
    /** 换行模式：br 表示把 <br> 转 \n（兼容旧 schema） */
    lineBreak?: 'br'
    /** so-novel paragraphTag：段落分隔正则（如 '<br>+'），优先于 lineBreak */
    paragraphTag?: string
    /** so-novel paragraphTagClosed：正文为闭合段落标签（如 <p>段落</p>） */
    paragraphTagClosed?: boolean
    /** so-novel filterTxt：正则，从正文中删除匹配文本（广告/站点尾巴） */
    filterTxt?: string
    /** so-novel filterTag：CSS 选择器，提取正文前先移除这些元素 */
    filterTag?: string
  }
  handler?: {
    /** 删除指定行（兼容旧 schema） */
    replace?: Array<{ type: string; value: number }>
    /** 解码 qsbs base64 脚本（document.writeln(qsbs.bb('...'))），so-novel 燃文/顶点正文用 */
    decodeQsbsBase64?: boolean
  }
}

/** 一条完整的书源规则 */
export interface NovelSourceRule {
  /** 书源名称 */
  name: string
  /** 站点根 URL */
  origin: string
  /** 最后修改时间（同步 LWW 用），导入时自动写入。 */
  updatedAt?: number
  /** 站点编码（默认 utf-8）。GBK 站点的 POST 搜索和响应解码需要该字段 */
  charset?: 'utf-8' | 'gbk'
  /** 搜索规则（不提供则 capabilities.search = false） */
  search?: SearchRule
  /** 目录规则（不提供则 capabilities.detail = false） */
  catalogs?: CatalogRule
  /** 正文规则（不提供则 capabilities.read = false） */
  content?: ContentRule
}