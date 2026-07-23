/**
 * Novel adapter registry.
 *
 * 已注册：
 *   - 笔趣阁 (22biqu.com):  搜索 + 详情 + 章节
 *   - 夸克小说榜 (quarkrank): 仅排行榜
 *   - 规则书源（JSON 配置驱动，内置 + 用户自定义）
 */
import type { INovelAdapter, NovelSiteDescriptor } from './types'
// aaatxt (aaatxt.com) 与 22biqu (22biqu.com) 已失效 (HTTP 502, 2026-07-23 实测), 移除
// import { AaatxtAdapter } from './sites/aaatxt'
// import { Biquge22Adapter } from './sites/biquge22'
import { Biquge345Adapter } from './sites/biquge345'
import { FsshuAdapter } from './sites/fsshu'
import { QuarkRankAdapter } from './sites/quarkrank'
import { RuleBasedAdapter } from './sites/rule-based'
import { builtInRules } from './rules'
import type { NovelSourceRule } from './rule-types'

// ─── adapter registry ──────────────────────────────────────

const adapters = new Map<string, INovelAdapter>()

function register(adapter: INovelAdapter): void {
  adapters.set(adapter.key, adapter)
}

// aaatxt / 22biqu 已失效 (502), 取消注册; 保留代码文件以备域名恢复时启用
// register(new AaatxtAdapter())
// register(new Biquge22Adapter())
register(new Biquge345Adapter())
register(new FsshuAdapter())
register(new QuarkRankAdapter())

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

  // 用户自定义规则：直接从 storage 读取，不依赖 store 初始化
  try {
    const raw = uni.getStorageSync('novel-source')
    if (raw) {
      const parsed = JSON.parse(raw)
      const customRules: NovelSourceRule[] = parsed?.customRules || []
      for (const rule of customRules) {
        try {
          const adapter = new RuleBasedAdapter(rule)
          if (!adapters.has(adapter.key))
            register(adapter)
        }
        catch {}
      }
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
