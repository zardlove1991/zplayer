/**
 * Wallpaper provider types — shared across all wallpaper sources.
 * 壁纸功能可插拔 Provider 架构：每个分类对应一个 provider，
 * UI 只依赖 IWallpaperProvider 接口，新增分类 = 新增一个 provider 实例。
 */

/** 壁纸条目（网格里的一张图） */
export interface WallpaperItem {
  /** 原图直链（用于应用壁纸 / 下载） */
  url: string
  /** 缩略图（用于网格预览，可等于 url） */
  thumb: string
  /** 标题（也用于下载文件名） */
  title: string
  /** 可选：原图分辨率，如 "1920x1080" */
  resolution?: string
  /** 可选：来源标签（必应搜索 / Lolicon / imgapi …） */
  source?: string
}

/** 拉取参数 */
export interface WallpaperFetchOptions {
  /** 期望数量；provider 可能按自身能力截断 */
  count?: number
}

/**
 * 壁纸 Provider 统一接口。
 * - searchable：UI 是否显示搜索框
 * - fetch(keyword)：searchable provider 传入关键词；空串表示默认/随机内容
 */
export interface IWallpaperProvider {
  readonly key: string
  readonly name: string
  /** 是否支持关键词搜索（分类显示搜索框） */
  readonly searchable: boolean
  /** 搜索框 placeholder 提示 */
  readonly searchHint?: string
  /** 搜索框初始值（如「坂井泉水」），可被用户修改 */
  readonly defaultKeyword?: string
  /** 是否支持「再来一批」刷新；静态列表（风景精选）为 false */
  readonly refreshable: boolean

  fetch(keyword?: string, opts?: WallpaperFetchOptions): Promise<WallpaperItem[]>
}

/** UI 展示用分类描述 */
export interface WallpaperCategory {
  key: string
  name: string
  searchable: boolean
  searchHint?: string
  defaultKeyword?: string
  refreshable: boolean
}