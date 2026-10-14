/**
 * Novel adapter registry.
 *
 * 已注册：规则书源（JSON 配置驱动，用户自定义或私有聚合插件导入）。
 */
import type { INovelAdapter, NovelSiteDescriptor } from './types'
import type { NovelSourceRule } from './rule-types'
import { RuleBasedAdapter } from './sites/rule-based'
import { localNovelAdapter } from './sites/local'
import { useNovelSourceStore } from '../stores/novel-source'

// ─── adapter registry ──────────────────────────────────────

const adapters = new Map<string, INovelAdapter>()

function register(adapter: INovelAdapter): void {
  adapters.set(adapter.key, adapter)
}

// 本地导入书伪书源：常驻注册（无网络、无 origin，健康检测自然跳过）
register(localNovelAdapter)

// ─── 规则书源懒注册 ─────────────────────────────────────────

/** Keys of registered user-defined rule adapters (removed when the rule is deleted). */
const _customRuleKeys = new Set<string>()
/** updatedAt 快照：规则重导（LWW 更新）后据此替换旧 adapter 实例 */
const _customRuleVersions = new Map<string, number>()

export function ruleKeyFromOrigin(origin: string): string {
  return origin
    .replace(/^https?:\/\//, '')
    .replace(/[./]/g, '_')
    .replace(/_+$/, '')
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
      _customRuleVersions.delete(key)
    }
  }

  // Register new rules / refresh rules whose content changed (LWW re-import)
  for (const rule of customRules) {
    const key = ruleKeyFromOrigin(rule.origin)
    const version = rule.updatedAt || 0
    if (!adapters.has(key) || _customRuleVersions.get(key) !== version) {
      try {
        const adapter = new RuleBasedAdapter(rule)
        register(adapter)
        _customRuleKeys.add(key)
        _customRuleVersions.set(key, version)
      }
      catch { /* 非法规则跳过，保留旧实例 */ }
    }
    else {
      _customRuleKeys.add(key)
    }
  }
}

function ensureRuleAdapters(): void {
  // Sync imported rules so plugin imports, edits, and deletions apply without a restart.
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
