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
import { RELA_SITES, RELA_WEB } from './sites/rela'
import { RuleBasedComicAdapter } from './sites/rule-based'
import { builtInRules } from './rules'
import { useComicSourceStore } from '../stores/comic-source'

/** 默认漫画源（历史/书架/健康检测的兜底 key）。 */
export const DEFAULT_COMIC_SITE = 'copymanga'

/** 内置硬编码漫画适配器全部合法 key（copymanga + rela 镜像），聚合插件按此白名单启用/清理。 */
export const BUILTIN_COMIC_KEYS: string[] = [
  DEFAULT_COMIC_SITE,
  ...RELA_SITES.map(s => s.key),
]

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
  syncBuiltinAdapters()
}

// ──── 内置硬编码漫画适配器（copymanga / rela 镜像）动态同步 ────

/** Keys registered via the builtin (hardcoded) path — removed when disabled. */
const _builtinKeys = new Set<string>()

function createBuiltinAdapter(key: string): IComicAdapter | null {
  try {
    if (key === 'copymanga') return new CopyMangaAdapter()
    const rela = RELA_SITES.find(s => s.key === key)
    if (rela) {
      return new CopyMangaAdapter({
        ...rela,
        webUrl: RELA_WEB,
        referer: RELA_WEB + '/',
      })
    }
  }
  catch {
    // PlatformHttp 未注入（纯 Node 测试 / 启动早期）：跳过
  }
  return null
}

/**
 * 按启用状态同步注册/注销内置硬编码漫画适配器：
 * - __INCLUDE_DEFAULT_SOURCES__=true（H5 开发 / 桌面默认源）：copymanga + rela1~3 全量注册
 * - 空壳模式（默认 false）：按 store.enabledBuiltinKeys（聚合插件 comicBuiltins 写入）注册
 * 每次注册表访问时调用（与 syncCustomRuleAdapters 同节奏），启用/停用即时生效。
 */
function syncBuiltinAdapters(): void {
  let enabledKeys: string[] = []
  try {
    enabledKeys = useComicSourceStore().enabledBuiltinKeys
  }
  catch {
    // Pinia not ready (pure Node test env) - skip
    enabledKeys = []
  }
  const enabled = new Set<string>(enabledKeys)
  if (__INCLUDE_DEFAULT_SOURCES__) {
    enabled.add('copymanga')
    for (const s of RELA_SITES) enabled.add(s.key)
  }

  // 注销已停用（或不再内置）的适配器
  for (const key of _builtinKeys) {
    if (!enabled.has(key)) {
      adapters.delete(key)
      _builtinKeys.delete(key)
    }
  }

  // 注册新启用（幂等；已存在的 key 不覆盖，避免与规则源冲突）
  for (const key of enabled) {
    if (_builtinKeys.has(key) || adapters.has(key)) continue
    const adapter = createBuiltinAdapter(key)
    if (adapter) {
      register(adapter)
      _builtinKeys.add(key)
    }
  }
}

// ──── 规则漫画源懒注册 ────

let _ruleRegistered = false
/** Keys of registered user-defined rule adapters (removed when the rule is deleted). */
const _customRuleKeys = new Set<string>()
/** Rule object currently registered per custom key (diff source for hot-update). */
const _customRuleByKey = new Map<string, ComicSourceRule>()

function registerCustomRule(rule: ComicSourceRule): void {
  try {
    const adapter = new RuleBasedComicAdapter(rule)
    if (!adapters.has(adapter.key)) {
      register(adapter)
      _customRuleKeys.add(adapter.key)
      _customRuleByKey.set(adapter.key, rule)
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
      _customRuleByKey.delete(key)
    }
  }

  // Register new rules; replace same-key rules whose content changed (hot-update)
  for (const rule of customRules) {
    const key = new RuleBasedComicAdapter(rule).key
    if (!adapters.has(key)) {
      registerCustomRule(rule)
      continue
    }
    if (_customRuleByKey.has(key) && _customRuleByKey.get(key) !== rule) {
      try {
        const adapter = new RuleBasedComicAdapter(rule)
        adapters.set(key, adapter)
        _customRuleByKey.set(key, rule)
      }
      catch { /* 规则非法：保留旧 adapter，不影响其他源 */ }
    }
    _customRuleKeys.add(key)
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
  // Always sync builtin hardcoded adapters so enable/disable applies without a restart
  syncBuiltinAdapters()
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
