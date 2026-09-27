// packages/shared/src/news/types.ts
// 新闻模块类型：热榜（60s API）+ RSS 订阅，统一输出 NewsItem。
// 契约以 fixtures 实测为准（__tests__/fixtures/，2026-09-27 curl 落档）：
// - 60s 信封 {code, message, data}；weibo 的 data 是裸数组、/v2/60s 的 data 是对象；
// - 知乎 item 无 hot_value 数值，只有 hot_value_desc 展示串（'5511 万热度'）；
// - 60s 日报条目是纯文本无外链（url: undefined），日报级信息（date/tip/link）挂 sourceMeta。

/** 热榜频道（60s API 端点）。bili 实测 500 不进默认清单，恢复后在此追加即可 */
export type HotlistChannel = '60s' | 'weibo' | 'zhihu' | 'douyin' | 'toutiao'

export interface HotlistChannelMeta {
  id: HotlistChannel
  name: string
  /** 布局形态：60s=纯文本日报；weibo/zhihu=排行列表；douyin/toutiao=图文卡 */
  layout: 'daily' | 'rank' | 'cover'
}

/** 频道元数据（UI 源导航 + 布局分发）；顺序即展示顺序 */
export const HOTLIST_CHANNELS: HotlistChannelMeta[] = [
  { id: '60s', name: '60秒读懂世界', layout: 'daily' },
  { id: 'weibo', name: '微博热搜', layout: 'rank' },
  { id: 'zhihu', name: '知乎热榜', layout: 'rank' },
  { id: 'douyin', name: '抖音热点', layout: 'cover' },
  { id: 'toutiao', name: '头条热榜', layout: 'cover' },
]

/** 一条 RSS 订阅（预设或用户自定义，设置页 CRUD） */
export interface RssFeedConfig {
  id: string
  name: string
  url: string
  /** 预设不可删只可停用；自定义可删 */
  builtIn: boolean
  enabled: boolean
}

/** 阅读方式：internal = 应用内阅读器窗口（主进程托管）；external = 系统浏览器 */
export type NewsReaderMode = 'internal' | 'external'

/** 归一化后的一条新闻（UI 唯一消费形态） */
export interface NewsItem {
  /** 列表键：`{channel}:{title}` 或 `rss:{feedId}:{link}`；parse 层按 key 去重保首条 */
  key: string
  title: string
  /** 60s 日报条目为纯文本无外链 → undefined，UI 渲染为不可点击行 + 复制按钮 */
  url?: string
  sourceKind: 'hotlist' | 'rss'
  channelId?: HotlistChannel
  feedId?: string
  sourceName: string
  /** 热度数值（微博/抖音/头条）；缺失不臆造 */
  hotValue?: number
  /** 热度展示串（知乎 hot_value_desc，如 '5511 万热度'）；与 hotValue 互不承诺同时存在 */
  hotLabel?: string
  /** 抖音/头条 item.cover、RSS description 首图；仅 http(s) 通过校验 */
  cover?: string
  /** 知乎 detail / RSS description 去 HTML 后截断（~200 字） */
  summary?: string
  /** formatDisplayDatetime 输出；解析失败原样保留（不臆造） */
  publishedAt?: string
}

export type NewsSourceStatus = 'idle' | 'loading' | 'ready' | 'error'
/** 错误分类的唯一正典定义（client.ts 的 NewsClientErrorKind 是它的别名） */
export type NewsErrorKind = 'config' | 'network' | 'http' | 'parse'

export interface NewsError {
  kind: NewsErrorKind
  message: string
}

/** 60s 日报级信息（/v2/60s 的 data 顶层字段，fixture 实测） */
export interface NewsDailyMeta {
  date: string
  /** 每日微语（data.tip） */
  tip?: string
  /** 日报全文出处链接（data.link，微信公众号文章） */
  link?: string
}

/** 单个源的运行状态（内存缓存，不持久化——cover 签名 URL 有时效，落盘必过期） */
export interface NewsSourceState {
  status: NewsSourceStatus
  error?: NewsError
  items: NewsItem[]
  fetchedAt?: number
  /** /v2/60s 专用：日报元信息（date 判跨天 / tip 页脚 / link 出处） */
  daily?: NewsDailyMeta
}
