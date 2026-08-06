/**
 * Novel adapter registry.
 *
 * 已注册：
 *   - 笔趣阁 (biquge1.com):  搜索 + 详情 + 章节 + 排行榜（主适配器）
 *   - 笔趣阁 ZD (zdzn.net):  仅详情 + 章节（备用，搜索被反爬）
 *   - 规则书源（JSON 配置驱动，内置 + 用户自定义）
 */
import type { INovelAdapter, NovelSiteDescriptor } from './types'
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
register(new Biquge1Adapter())
register(new ZdznAdapter())
register(new FsshuAdapter())

// ─── 规则书源懒注册 ─────────────────────────────────────────

let _ruleRegistered = false

function ensureRuleAdapters(): void {
  if (_ruleRegistered) return
  _ruleRegistered = true

  // 内置规则
  for (const rule of builtInRules) {
    try {
      const adapter = new RuleBasedAdapter(rule)
      // 跳过与硬编码 adapter（biquge22 等）同 key 的规则
      if (!adapters.has(adapter.key))
        register(adapter)
    }
    catch {}
  }

  // 用户自定义规则：从 novel-source store 读（Pinia 持久化），不直接碰 storage
  try {
    const customRules = useNovelSourceStore().customRules
    for (const rule of customRules) {
      try {
        const adapter = new RuleBasedAdapter(rule)
        if (!adapters.has(adapter.key))
          register(adapter)
      }
      catch {}
    }
  }
  catch {}
}

// ─── public helpers ────────────────────────────────────────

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
