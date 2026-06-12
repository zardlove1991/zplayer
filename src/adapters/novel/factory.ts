/**
 * Novel adapter registry.
 *
 * Currently registers 笔趣阁 (22biqu.com) — a free HTML-based novel site
 * that provides search, catalog, and chapter content without any API key.
 */
import type { INovelAdapter, NovelSiteDescriptor } from './types'
import { Biquge22Adapter } from './sites/biquge22'

// ─── adapter registry ──────────────────────────────────────

const adapters = new Map<string, INovelAdapter>()

function register(adapter: INovelAdapter): void {
  adapters.set(adapter.key, adapter)
}

register(new Biquge22Adapter())

// ─── public helpers ────────────────────────────────────────

/** Get an adapter by its key, or undefined if not registered. */
export function getNovelAdapter(key: string): INovelAdapter | undefined {
  return adapters.get(key)
}

/** Get all registered adapters. */
export function getAllNovelAdapters(): INovelAdapter[] {
  return Array.from(adapters.values())
}

/** Get site descriptors for UI. */
export function getAllNovelSites(): NovelSiteDescriptor[] {
  return getAllNovelAdapters().map(a => ({
    key: a.key,
    name: a.name,
    capabilities: a.capabilities,
  }))
}

/** Get only adapters that support search. */
export function getSearchableNovelAdapters(): INovelAdapter[] {
  return getAllNovelAdapters().filter(a => a.capabilities.search)
}
