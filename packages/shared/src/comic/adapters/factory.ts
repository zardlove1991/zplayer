/**
 * Comic adapter registry.
 *
 * 已注册：
 *   - copymanga（拷贝漫画 api.2024manga.com）: 搜索 + 详情 + 章节 + 正文 + 首页 + 排行（主适配器）
 */
import type { ComicSiteDescriptor, IComicAdapter } from './types'
import { CopyMangaAdapter } from './sites/copymanga'

// ──── adapter registry ────

const adapters = new Map<string, IComicAdapter>()
let initialized = false

function register(adapter: IComicAdapter): void {
  adapters.set(adapter.key, adapter)
}

// lazy 注册：避免模块加载时（ESM import 链早于 main.ts 的 setPlatformHttp 执行）top-level new adapter
// 调用 useHttpClient() 触发 PlatformHttp 未注入报错。首次访问时才注册，此时注入已完成。
function registerAll(): void {
  if (initialized) return
  initialized = true
  register(new CopyMangaAdapter())
}

/** Get an adapter by its key, or undefined if not registered. */
export function getComicAdapter(key: string): IComicAdapter | undefined {
  registerAll()
  return adapters.get(key)
}

/** Get all registered adapters. */
export function getAllComicAdapters(): IComicAdapter[] {
  registerAll()
  return Array.from(adapters.values())
}

/** Get site descriptors for UI. */
export function getAllComicSites(): ComicSiteDescriptor[] {
  registerAll()
  return getAllComicAdapters().map(a => ({
    key: a.key,
    name: a.name,
    capabilities: a.capabilities,
  }))
}

/** Get only adapters that support search. */
export function getSearchableComicAdapters(): IComicAdapter[] {
  registerAll()
  return getAllComicAdapters().filter(a => a.capabilities.search)
}

/** Get only adapters that support home page. */
export function getHomeComicAdapters(): IComicAdapter[] {
  registerAll()
  return getAllComicAdapters().filter(a => a.capabilities.home)
}