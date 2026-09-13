/**
 * Novel adapter types — shared across all novel site adapters.
 */

/** Capabilities that a novel adapter may support. */
export interface NovelCapabilities {
  search: boolean
  detail: boolean
  read: boolean
  /** 能拉取排行榜（如夸克小说榜、起点榜单等） */
  rank: boolean
  /** 能按分类浏览书籍（如规则站分类列表） */
  category: boolean
}

/** A single search result from a novel site. */
export interface NovelSearchResult {
  site: string
  bookId: string
  title: string
  author: string
  description?: string
  coverUrl?: string
  latestChapter?: string
  /** 连载状态原文（连载中/已完结/完本…，站点原样文案，UI 用 normalizeNovelStatus 归一） */
  status?: string
  url?: string
}

/** Full book detail including chapter list. */
export interface NovelBook {
  site: string
  bookId: string
  title: string
  author: string
  description?: string
  coverUrl?: string
  tags?: string[]
  /** 最新章节名（可选，部分规则源解析详情页提供） */
  latestChapter?: string
  /** 最新章节链接（可选，规则源 latestChapterUrl 解析 href） */
  latestChapterUrl?: string
  /** 连载状态原文（连载中/已完结/完本…，站点原样文案，UI 用 normalizeNovelStatus 归一） */
  status?: string
  /** 最后更新时间原文（可选，规则源 latestUpdateTime 解析；格式因站而异，判定断更用） */
  lastUpdateTime?: string
  sourceUrl?: string
  chapters: NovelChapter[]
  /**
   * 服务端目录总页数 (adapter 解析首页时拿到 maxPage)。
   * 详情页会基于此判断是否需要调 preloadAllChapters 后台预加载。
   */
  totalPages?: number
  /**
   * 服务端总章节数（可选；部分源页面头部有"共 N 章"文案）。
   * 目录页/详情页展示总数用，无需翻页抓取。
   */
  totalChapters?: number
}

/** A chapter entry in the book's table of contents. */
export interface NovelChapter {
  id: string
  title: string
  url?: string
  volume?: string
}

/** 章内分页的某一页内容（章内分页源用，如 sourceA 长章拆成多页）。 */
export interface ChapterPage {
  /** 该页正文（纯文本，按 \n 换行） */
  content: string
  /** 本章总页数（章内分页源 >1，普通源 =1） */
  totalPages: number
}

/** Descriptor for UI display (site list / channel picker). */
export interface NovelSiteDescriptor {
  key: string
  name: string
  capabilities: NovelCapabilities
}

// ─── 排行榜扩展（用于支持榜单能力的 adapter） ──

/** 性别分类 */
export type Gender = 'male' | 'female'

/** 榜单类型 —— 由各 adapter 内部映射到自家的枚举 */
export type RankKey = string

/** 拉榜选项（gender/rank 由各 adapter 自行解释） */
export interface RankOptions {
  gender: Gender
  rank: RankKey
  /** 拉取前 N 条，默认 30 */
  topN?: number
}

/**
 * 榜单原始条目（adapter 通用协议）
 *
 * 不含可读的章节 URL —— adapter 自身可能没有"读到正文"的能力
 * （如夸克只有深链）。上层（composable）负责把 title+author 关联到能读的源。
 */
export interface RankEntry {
  /** 原始 ID（如夸克的 author/title 组合） */
  id: string
  title: string
  author: string
  coverUrl: string
  description: string
  category: string
  status: string
  score: string
  tags: string[]
  /** 最新章节名（可选，部分源提供） */
  latestChapter?: string
  /** 适配器原始的详情/深链 —— 阅读入口由 composable 决定 */
  sourceUrl: string
}

/**
 * 适配器统一接口
 *
 * 所有方法都是可选的 —— adapter 只需要实现自己能力范围内的部分。
 * `capabilities` 字段声明它实际支持哪些能力。
 *
 * 能力矩阵示例：
 *   - sourceC:  search + detail + read
 *   - rank-only source: rank
 */
export interface INovelAdapter {
  readonly key: string
  readonly name: string
  readonly capabilities: NovelCapabilities
  /** 站点根 URL（含协议，如 http://novel-get.test）。健康检测用它做连通性探测，须保真协议。 */
  readonly origin?: string

  search?(keyword: string, page?: number): Promise<NovelSearchResult[]>
  getBookDetail?(bookId: string): Promise<NovelBook>
  /**
   * 后台并发预加载全部分页（仅服务端硬编码分页的源需要实现，如 sourceB/sourceC）。
   * 应自行限流（如并发 3），返回完整 chapters 列表。
   * 不支持时可省略。
   */
  preloadAllChapters?(bookId: string): Promise<NovelChapter[]>
  /**
   * 拉取目录某一页的章节列表（目录页 UI 分页用，如 sourceA/sourceB 的 index_N.html）。
   * @param bookId 书籍 ID
   * @param page   页码（从 1 开始）
   */
  getCatalogPage?(bookId: string, page: number): Promise<NovelChapter[]>
  getChapterContent?(bookId: string, chapterId: string, chapterUrl?: string): Promise<string>
  /**
   * 拉取章内分页的某一页（章内分页源用，如 sourceA 长章拆成 N 页）。
   * 阅读器先取第 1 页渲染，滚到底再懒加载后续页，避免一次性抓取/渲染整章卡顿。
   * 不支持的源可省略（此时走 getChapterContent 一次性返回整章）。
   * @param chapterUrl 章节 URL（第 1 页）
   * @param page       页码（从 1 开始）
   * @param options    可选传输参数（timeout/retries）。阅读器探测第 1 页时传短超时
   *                   快失败，离线时尽快回退本地缓存，不拖 15s×3 次重试
   */
  getChapterPage?(chapterUrl: string, page: number, options?: { timeout?: number, retries?: number }): Promise<ChapterPage>
  getRankings?(opts: RankOptions): Promise<RankEntry[]>

  /**
   * 按分类拉取书籍列表（分页）。
   * @param categoryId  分类 ID（adapter 自行解释，如 sourceA 的 list1~list8）
   * @param page        页码（从 1 开始）
   * @param topN        每页条数（adapter 可忽略，使用站点默认）
   */
  getCategoryBooks?(categoryId: string, page: number, topN?: number): Promise<CategoryResult>
  /**
   * 返回该 adapter 支持浏览的分类列表（供 UI 渲染分类选择器）。
   * 不支持的 adapter 可省略（此时 category 能力声明应为 false）。
   */
  getCategories?(): NovelCategory[]
}

// ─── 分类浏览扩展 ──────────────────────────────────────────

/** 分类书籍条目（复用 RankEntry 结构，category 固定为当前分类名） */
export type CategoryEntry = RankEntry

/** 分类浏览结果 */
export interface CategoryResult {
 /** 当前页书籍列表 */
 books: CategoryEntry[]
 /** 总页数（站点分页总数） */
 totalPages: number
 /** 当前页码 */
 page: number
}

/** 分类描述符（供 UI 展示分类选择器） */
export interface NovelCategory {
 /** adapter 内部使用的分类 ID（如 "list1"） */
 id: string
 /** 分类显示名（如 "玄幻"） */
 name: string
}
