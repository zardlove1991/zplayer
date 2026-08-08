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
  /** 最后修改时间（同步 LWW 用），导入时自动写入。 */
  updatedAt?: number
  /** 站点编码（默认 utf-8）。GBK 站点的 POST 搜索和响应解码需要此字段 */
  charset?: 'utf-8' | 'gbk'
  /** 搜索规则（不提供则 capabilities.search = false） */
  search?: SearchRule
  /** 目录规则（不提供则 capabilities.detail = false） */
  catalogs?: CatalogRule
  /** 正文规则（不提供则 capabilities.read = false） */
  content?: ContentRule
}
