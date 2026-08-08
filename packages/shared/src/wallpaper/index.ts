// wallpaper shared barrel: 可插拔 Provider 注册表。
// 调用方通过 getAllWallpaperProviders() / getWallpaperProvider(key) 访问，
// 不直接 new provider（lazy 注册避免模块加载期副作用）。
export * from './types'
export * from './presets'

import type { IWallpaperProvider, WallpaperCategory } from './types'
import { AcgProvider } from './providers/acg'
import { BeautyProvider } from './providers/beauty'
import { BingDailyProvider } from './providers/bing-daily'
import { BingSearchProvider } from './providers/bing-search'
import { LoliconProvider } from './providers/lolicon'
import { PicsumProvider } from './providers/picsum'

// ──── provider registry ────

const providers = new Map<string, IWallpaperProvider>()
let initialized = false

function register(provider: IWallpaperProvider): void {
  providers.set(provider.key, provider)
}

/** 注册自定义 provider（可插拔扩展点）。 */
export function registerWallpaperProvider(provider: IWallpaperProvider): void {
  register(provider)
}

// lazy 注册：首次访问才实例化，避免模块加载期（ESM import 链早于 main.ts）发起网络副作用。
function registerDefaults(): void {
  if (initialized) return
  initialized = true
  register(new BingDailyProvider())
  register(new PicsumProvider())
  register(new AcgProvider())
  register(new LoliconProvider({ key: 'cosplay', name: 'Cosplay', tag: 'Cosplay', searchable: true, searchHint: '输入角色名，如：初音未来' }))
  register(new BeautyProvider())
  // 坂井泉水分类 = 必应搜索 + 预置关键词，搜索框可改任意人名
  register(new BingSearchProvider({ key: 'sakai', name: '坂井泉水', defaultKeyword: '坂井泉水', searchHint: '输入人名 / 关键词，如：坂井泉水、迪丽热巴' }))
}

/** 获取全部已注册 provider。 */
export function getAllWallpaperProviders(): IWallpaperProvider[] {
  registerDefaults()
  return Array.from(providers.values())
}

/** 按 key 获取 provider，未注册返回 undefined。 */
export function getWallpaperProvider(key: string): IWallpaperProvider | undefined {
  registerDefaults()
  return providers.get(key)
}

/** 获取 UI 分类描述列表（保持注册顺序）。 */
export function getWallpaperCategories(): WallpaperCategory[] {
  return getAllWallpaperProviders().map(p => ({
    key: p.key,
    name: p.name,
    searchable: p.searchable,
    searchHint: p.searchHint,
    defaultKeyword: p.defaultKeyword,
    refreshable: p.refreshable,
  }))
}