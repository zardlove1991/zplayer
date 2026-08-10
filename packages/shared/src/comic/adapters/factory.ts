/**
 * Comic adapter registry.
 *
 * 已注册：
 *   - copymanga（拷贝漫画 api.2024manga.com）: 搜索 + 详情 + 章节 + 正文 + 首页 + 排行（主适配器）
 *   - rela1/rela2/rela3（热辣漫画 mapi.hotmangas*.com）: 拷贝同后端镜像，能力同主源，互为容灾
 *   - 规则漫画源（JSON 配置驱动，内置 zymk + 用户自定义，复用 novel rule-based 思路）
 */
import type { ComicSiteDescriptor, IComicAdapter } from './types'
import type { ComicSourceRule } from './rule-types'
import { CopyMangaAdapter } from './sites/copymanga'
import { createRelaAdapters } from './sites/rela'
import { RuleBasedComicAdapter } from './sites/rule-based'
import { builtInRules } from './rules'
import { useComicSourceStore } from '../stores/comic-source'

/** 默认漫画源（历史/书架/健康检测的兜底 key）。 */
export const DEFAULT_COMIC_SITE = 'copymanga'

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
  // 空壳模式（默认 __INCLUDE_DEFAULT_SOURCES__=false）：不注册内置漫画源，漫画源由聚合插件/用户规则提供
  if (__INCLUDE_DEFAULT_SOURCES__) {
    register(new CopyMangaAdapter())
    for (const adapter of createRelaAdapters()) register(adapter)
  }
}

// ──── 规则漫画源懒注册 ────

let _ruleRegistered = false
/** Keys of registered user-defined rule adapters (removed when the rule is deleted). */
const _customRuleKeys = new Set<string>()

function registerCustomRule(rule: ComicSourceRule): void {
  try {
    const adapter = new RuleBasedComicAdapter(rule)
    if (!adapters.has(adapter.key)) {
      register(adapter)
      _customRuleKeys.add(adapter.key)
    }
  }
  catch { /* 规则非法：跳过注册，不影响其他源 */ }
}

/**
 * Re-register custom rules after import/remove so changes take effect immediately.
 * Called on every registry access; idempotent.
 */
export function syncCustomRuleAdapters(): void {
  let customRules: ComicSourceRule[]
  try {
    customRules = useComicSourceStore().customRules
  }
  catch {
    // Pinia not ready (e.g. pure Node test env) - skip
    return
  }

  // Unregister rules that no longer exist in the store
  const activeKeys = new Set(customRules.map(r => new RuleBasedComicAdapter(r).key))
  for (const key of _customRuleKeys) {
    if (!activeKeys.has(key)) {
      adapters.delete(key)
      _customRuleKeys.delete(key)
    }
  }

  // Register new rules (idempotent)
  for (const rule of customRules) {
    const key = new RuleBasedComicAdapter(rule).key
    if (!adapters.has(key)) {
      registerCustomRule(rule)
    }
    else {
      _customRuleKeys.add(key)
    }
  }
}

function ensureRuleAdapters(): void {
  if (!_ruleRegistered) {
    _ruleRegistered = true

    // Built-in rules（VITE_DEFAULT_SOURCES=false 时为空壳，不注入内置规则）
    if (__INCLUDE_DEFAULT_SOURCES__) {
      for (const rule of builtInRules) {
        try {
          const adapter = new RuleBasedComicAdapter(rule)
          // Skip rules whose key collides with a hardcoded adapter
          if (!adapters.has(adapter.key))
            register(adapter)
        }
        catch { /* 非法内置规则：跳过 */ }
      }
    }
  }

  // Always sync custom rules so imports/deletions apply without a restart
  syncCustomRuleAdapters()
}

// --- public helpers ────────────────────────────────────────

/** Get an adapter by its key, or undefined if not registered. */
export function getComicAdapter(key: string): IComicAdapter | undefined {
  registerAll()
  ensureRuleAdapters()
  return adapters.get(key)
}

/** Get all registered adapters. */
export function getAllComicAdapters(): IComicAdapter[] {
  registerAll()
  ensureRuleAdapters()
  return Array.from(adapters.values())
}

/** Get site descriptors for UI. */
export function getAllComicSites(): ComicSiteDescriptor[] {
  registerAll()
  ensureRuleAdapters()
  return getAllComicAdapters().map(a => ({
    key: a.key,
    name: a.name,
    capabilities: a.capabilities,
  }))
}

/** Get only adapters that support search. */
export function getSearchableComicAdapters(): IComicAdapter[] {
  registerAll()
  ensureRuleAdapters()
  return getAllComicAdapters().filter(a => a.capabilities.search)
}

/** Get only adapters that support home page. */
export function getHomeComicAdapters(): IComicAdapter[] {
  registerAll()
  ensureRuleAdapters()
  return getAllComicAdapters().filter(a => a.capabilities.home)
}

/** Get only adapters that support ranking. */
export function getRankableComicAdapters(): IComicAdapter[] {
  registerAll()
  ensureRuleAdapters()
  return getAllComicAdapters().filter(a => a.capabilities.rank)
}

