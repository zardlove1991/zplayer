/**
 * Novel adapter registry.
 *
 * 已注册：
 *   - 笔趣阁 (biquge1.com):  搜索 + 详情 + 章节 + 排行榜（主适配器）
 *   - 笔趣阁 ZD (zdzn.net):  仅详情 + 章节（备用，搜索被反爬）
 *   - 规则书源（JSON 配置驱动，内置 + 用户自定义）
 */
import type { INovelAdapter, NovelSiteDescriptor } from './types'
import type { NovelSourceRule } from './rule-types'
import { Biquge1Adapter } from './sites/biquge1'
import { ZdznAdapter } from './sites/zdzn'
import { FsshuAdapter } from './sites/fsshu'
import { RuleBasedAdapter } from './sites/rule-based'
import { builtInRules } from './rules'
import { useNovelSourceStore } from '../stores/novel-source'

// ─── adapter registry ──────────────────────────────────────

const adapters = new Map<string, INovelAdapter>()

function register(adapter: INovelAdapter): void {
  adapters.set(adapter.key, adapter)
}

// biquge345 / aaatxt / 22biqu 已失效 (Cloudflare CDN IP 被 GFW 间歇封锁 + DNS 污染)，
// 适配器文件保留以备域名恢复时启用。
// biquge1.com (2026-08) 是干净的杰奇 CMS 皮肤站，结构同 fsshu，完整替代 biquge345。
// zdzn.net 同为备用，搜索被反爬 (/api/search 要 JS 混淆字段)，仅做详情/阅读。
// 空壳模式（默认 __INCLUDE_DEFAULT_SOURCES__=false）：不注册内置小说源，书源由聚合插件/用户规则提供
if (__INCLUDE_DEFAULT_SOURCES__) {
  register(new Biquge1Adapter())
  register(new ZdznAdapter())
  register(new FsshuAdapter())
}

// ─── 规则书源懒注册 ─────────────────────────────────────────

let _ruleRegistered = false
/** Keys of registered user-defined rule adapters (removed when the rule is deleted). */
const _customRuleKeys = new Set<string>()

function ruleKeyFromOrigin(origin: string): string {
  return origin
    .replace(/^https?:\/\//, '')
    .replace(/[./]/g, '_')
    .replace(/_+$/, '')
}

function registerCustomRule(rule: NovelSourceRule): void {
  try {
    const adapter = new RuleBasedAdapter(rule)
    if (!adapters.has(adapter.key)) {
      register(adapter)
      _customRuleKeys.add(adapter.key)
    }
  }
  catch {}
}

/**
 * Re-register custom rules after import/remove so changes take effect immediately.
 * Called on every registry access; idempotent.
 */
export function syncCustomRuleAdapters(): void {
  let customRules: NovelSourceRule[]
  try {
    customRules = useNovelSourceStore().customRules
  }
  catch {
    // Pinia not ready (e.g. pure Node test env) - skip
    return
  }

  // Unregister rules that no longer exist in the store
  const activeKeys = new Set(customRules.map(r => ruleKeyFromOrigin(r.origin)))
  for (const key of _customRuleKeys) {
    if (!activeKeys.has(key)) {
      adapters.delete(key)
      _customRuleKeys.delete(key)
    }
  }

  // Register new rules (idempotent)
  for (const rule of customRules) {
    const key = ruleKeyFromOrigin(rule.origin)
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
          const adapter = new RuleBasedAdapter(rule)
          // Skip rules whose key collides with a hardcoded adapter
          if (!adapters.has(adapter.key))
            register(adapter)
        }
        catch {}
      }
    }
  }

  // Always sync custom rules so imports/deletions apply without a restart
  syncCustomRuleAdapters()
}

// --- public helpers ────────────────────────────────────────

/** Get an adapter by its key, or undefined if not registered. */
export function getNovelAdapter(key: string): INovelAdapter | undefined {
  ensureRuleAdapters()
  return adapters.get(key)
}

/** Get all registered adapters. */
export function getAllNovelAdapters(): INovelAdapter[] {
  ensureRuleAdapters()
  return Array.from(adapters.values())
}

/** Get site descriptors for UI. */
export function getAllNovelSites(): NovelSiteDescriptor[] {
  ensureRuleAdapters()
  return getAllNovelAdapters().map(a => ({
    key: a.key,
    name: a.name,
    capabilities: a.capabilities,
  }))
}

/** Get only adapters that support search. */
export function getSearchableNovelAdapters(): INovelAdapter[] {
  ensureRuleAdapters()
  return getAllNovelAdapters().filter(a => a.capabilities.search)
}

/** Get only adapters that support ranking. */
export function getRankableNovelAdapters(): INovelAdapter[] {
  ensureRuleAdapters()
  return getAllNovelAdapters().filter(a => a.capabilities.rank)
}

/** Get only adapters that support category browsing. */
export function getCategoryNovelAdapters(): INovelAdapter[] {
  ensureRuleAdapters()
  return getAllNovelAdapters().filter(a => a.capabilities.category)
}
