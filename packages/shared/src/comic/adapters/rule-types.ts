/**
 * 规则驱动漫画源的类型定义
 *
 * 复用 novel 规则书源（rule-based）的思路：用 JSON 配置描述一个漫画站的
 * 搜索 / 详情+目录 / 正文（图片页）/ 排行 / 首页，由 RuleBasedComicAdapter
 * 解释执行，零代码添加漫画源。
 *
 * 与 novel 规则的关键差异：
 *   - 正文不是文本，而是「图片 URL 列表」：content 规则负责从章节页提取 <img>
 *     的懒加载属性（data-src / data-original / data-lazy-src / src 等）
 *   - 目录按「卷/分组」组织（getChapters(bookId, groupId)），详情页即目录页时
 *     分组可省略（引擎兜底生成 default 分组）
 *   - 排行（rank）与首页（home）都是「列表页 + 条目提取」，规则形状与搜索一致
 *
 * 注意：所有选择器基于 node-html-parser 的 querySelector/querySelectorAll，
 * 支持标准 CSS 选择器；attr 取属性，默认取 textContent。
 */

/** 单个选择器规则（形状对齐 novel SelectorRule） */
export interface ComicSelectorRule {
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

/** 列表条目信息提取规则（搜索 / 排行 / 首页共用） */
export interface ComicListInfoRule {
  image?: ComicSelectorRule
  bookName: ComicSelectorRule
  author?: ComicSelectorRule
  /** 条目详情链接（读 href） */
  pathname: ComicSelectorRule
  latestChapter?: ComicSelectorRule
  /** 分类/标签（列表页通常只有一个） */
  categories?: ComicSelectorRule
  /** 人气/热度（文本数字） */
  popular?: ComicSelectorRule
}

/** 搜索规则 */
export interface ComicSearchRule {
  pathname: string
  method: 'get' | 'post'
  /** POST 时用 FormData 格式 */
  queryType?: 'FormData'
  /** 查询参数，值可以是 string 或 { type: 'query' }（keyword 占位） */
  query: Record<string, string | { type: 'query' }>
  /** 搜索请求 Cookie（so-novel search.cookies 格式：{k: v, ...} 或原始 Cookie 串） */
  cookies?: string
  /** query 分页参数名（如 page）；不提供则忽略页码 */
  pageParam?: string
  rules: {
    wrapContainer: { selector: string }
    infomation: ComicListInfoRule
  }
}

/** 目录（详情）规则 */
export interface ComicCatalogRule {
  rules: {
    /**
     * 分页目录：
     *  - "下一页"按钮（文本为"下一页"，href 指向下一页）
     *  - select/option 下拉菜单：匹配到的 option 元素会收集 value/href 作为全部分页 URL 一次性抓取
     */
    pagination?: { selector: string; fullpath?: boolean }
    /** 重定向（某些站点详情页会跳转） */
    redirect?: ComicSelectorRule
    /** 章节链接容器（a[href] 列表） */
    wrapContainer: { selector: string }
    /** 相对章节链接提取分组/卷名（可选；缺省时所有章节归入 default 分组） */
    group?: ComicSelectorRule
    /** 相对章节链接提取页数（文本，如 "12P"） */
    pageCount?: ComicSelectorRule
    infomation: {
      bookName?: ComicSelectorRule
      author?: ComicSelectorRule
      image?: ComicSelectorRule
      categories?: ComicSelectorRule
      latestChapter?: ComicSelectorRule
      latestUpdateTime?: ComicSelectorRule
      description?: ComicSelectorRule
      status?: ComicSelectorRule
      region?: ComicSelectorRule
    }
  }
  /**
   * 目录页 URL 模板。`%s` 会被 bookId 替换；bookId 是完整 URL 时，
   * 先用 idRegex 提取 id，没有 idRegex 则取最后一段路径（如 .../manhua/123/ → 123）。
   * 不提供时目录与详情共用 bookId 页面。
   */
  urlTemplate?: string
  /** 从完整 book URL 提取 id 的正则，仅当提供 urlTemplate 时生效；取第一个捕获组 */
  idRegex?: string
}

/** 章节正文规则（图片页） */
export interface ComicContentRule {
  rules: {
    /** 图片容器选择器（缺省 = 整个文档） */
    wrapContainer?: { selector: string }
    /** 图片元素选择器（缺省 img） */
    image?: { selector: string }
    /**
     * 图片 URL 属性：字符串或候选数组（按顺序取第一个非空）。
     * 缺省探测常见懒加载属性：data-src → data-original → data-lazy-src → data-url → src。
     */
    attr?: string | string[]
    /** 图片 URL 正则替换（如去掉防盗链参数 / 低清后缀）；配合 urlFilterReplace */
    urlFilter?: string
    urlFilterReplace?: string
    /** 跳过 URL 匹配该正则的占位图（如 loading.gif） */
    skipUrl?: string
    /** 章内分页（"下一页"链接），递归拼接图片（最多 10 页） */
    pagination?: { selector: string }
    /** 上一话链接（读 href，相对当前页解析） */
    prev?: { selector: string }
    /** 下一话链接（读 href，相对当前页解析） */
    next?: { selector: string }
    /** 章节标题选择器（缺省取 URL 最后一段） */
    titleContainer?: { selector: string }
    /** 提取前删除这些元素（CSS 选择器） */
    filterTag?: string
    /**
     * 内嵌 script JSON 提取（正文图集不在 DOM <img> 而在 window.<var>={...} 裸 JS 对象时）。
     * 引擎用 extractScriptJson + looseJsonParse 解析，优先于 DOM 图片规则。
     */
    scriptJson?: {
      /** 全局变量名（默认 comicInfo） */
      varName?: string
      /** 图片 URL 数组路径（点分隔，如 current_chapter.chapter_img_list） */
      imagesPath?: string
      /** 章节标题路径（如 current_chapter.chapter_name） */
      titlePath?: string
      /** 漫画 ID 路径（如数字 comic_id，用于 prev/next URL 模板 %c 占位） */
      comicIdPath?: string
      /** 上一话 ID 路径（值可为完整 URL / 相对 URL / id） */
      prevPath?: string
      /** 下一话 ID 路径 */
      nextPath?: string
      /** 上一话 URL 模板：%c=comicId，%s=prev 字段值；缺省把字段值按 origin 解析 */
      prevUrlTemplate?: string
      /** 下一话 URL 模板：%c=comicId，%s=next 字段值；缺省把字段值按 origin 解析 */
      nextUrlTemplate?: string
    }
  }
  /**
   * 章节 URL 模板。`%s` 替换 chapterId；当 chapterId 不是完整 URL 时使用。
   * 缺省按 `${origin}/${chapterId}` 拼接。
   */
  chapterUrlTemplate?: string
}

/** 排行规则（拉取榜单列表页） */
export interface ComicRankRule {
  pathname: string
  /** query 分页参数名（如 page）；不提供则忽略页码 */
  pageParam?: string
  /** pathname 含 %p 时按路径分页替换（如 /rank/%p.html，页码从 1 开始） */
  rules: {
    wrapContainer: { selector: string }
    infomation: ComicListInfoRule
  }
}

/** 首页区块规则（对应 ComicHomeResult.weeklyFree / weeklyUpdates） */
export interface ComicHomeSectionRule {
  /** 区块 key：weeklyFree 每周免费 / weeklyUpdates 每周更新 */
  key: 'weeklyFree' | 'weeklyUpdates'
  pathname: string
  rules: {
    wrapContainer: { selector: string }
    infomation: ComicListInfoRule
  }
}

export interface ComicHomeRule {
  sections: ComicHomeSectionRule[]
}

/** 一条完整的漫画源规则 */
export interface ComicSourceRule {
  /** 书源名称 */
  name: string
  /** 站点根 URL（保真协议，可能为 http://） */
  origin: string
  /** 最后修改时间（导入时自动写入） */
  updatedAt?: number
  /** 搜索规则（不提供则 capabilities.search = false） */
  search?: ComicSearchRule
  /** 目录规则（不提供则 capabilities.detail = false） */
  catalogs?: ComicCatalogRule
  /** 正文规则（不提供则 capabilities.read = false） */
  content?: ComicContentRule
  /** 排行规则（不提供则 capabilities.rank = false） */
  rank?: ComicRankRule
  /** 首页规则（不提供则 capabilities.home = false） */
  home?: ComicHomeRule
}
