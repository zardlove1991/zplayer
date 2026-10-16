// packages/shared/src/core/persist-migrations.ts
// 持久化 store 的 schema 迁移登记表 + 各 store 的迁移实现。
// 机制见 storage-schema.ts；本文件是「每个 store 首次结构演进时加一组」的业务侧清单。
// 经 core/index.ts 的副作用 import，任何 import @zplayer/shared/core 的端自动完成登记。

import { registerPersistSchema, type PersistMigration } from './storage-schema'

/** video/history v0→v1（示例交付，登记随真实结构演进任务打开）。
 * v0: episodeProgressMap: Record<number, {progress,duration}>（键是裸集数，不带 playFlag，跨线路追剧串线）
 * v1: Record<string, {progress,duration,updatedAt}>，键 `${playFlag}::${epIndex}`
 */
export const migrateHistoryV0toV1: PersistMigration = (data) => {
  if (!Array.isArray(data)) return data
  return data.map((item) => {
    if (!item || typeof item !== 'object') return item
    const rec = item as Record<string, unknown>
    const rawMap = rec.episodeProgressMap
    if (!rawMap || typeof rawMap !== 'object') return { ...rec, episodeProgressMap: {} }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue
      const ep = v as { progress?: unknown, duration?: unknown }
      out[`${String(rec.playFlag ?? '')}::${Number(k)}`] = {
        progress: Number(ep.progress ?? 0),
        duration: Number(ep.duration ?? 0),
        updatedAt: Number(rec.updatedAt ?? 0),
      }
    }
    return { ...rec, episodeProgressMap: out }
  })
}

/** novel-source v0→v1：纯数据规范化——每条 customRule 补数值 updatedAt、丢弃缺 name/origin 的脏条目。
 * 消费侧（novel-source.ts importRules 对缺 updatedAt 已容错）零改动 ⇒ 首个真实启用的迁移。 */
export const migrateNovelSourceV0toV1: PersistMigration = (data) => {
  if (!data || typeof data !== 'object') return data
  const rec = data as { customRules?: unknown }
  if (!Array.isArray(rec.customRules)) return data
  return {
    ...rec,
    customRules: rec.customRules
      .filter((r): r is Record<string, unknown> =>
        !!r && typeof r === 'object' && !!(r as Record<string, unknown>).name && !!(r as Record<string, unknown>).origin,
      )
      .map(r => ({ ...r, updatedAt: Number((r as Record<string, unknown>).updatedAt ?? 0) })),
  }
}

/** site v0→v1（示例交付，登记随真实结构演进任务打开）。
 * sites[] 逐项：updatedAt 必填化（缺省补 0）+ 早期泛化 type 收敛（'t3'→'t3-alist'）。
 * 消费侧若依赖旧行为需与 store 侧结构变更同任务激活。 */
export const migrateSiteV0toV1: PersistMigration = (data) => {
  if (!data || typeof data !== 'object') return data
  const rec = data as { sites?: unknown }
  if (!Array.isArray(rec.sites)) return data
  return {
    ...rec,
    sites: rec.sites.map((s) => {
      if (!s || typeof s !== 'object') return s
      const site = s as Record<string, unknown>
      return {
        ...site,
        type: site.type === 't3' ? 't3-alist' : site.type,
        updatedAt: Number(site.updatedAt ?? 0),
      }
    }),
  }
}

// ---- 登记（store key = defineStore 的 $id，即存储键）----
registerPersistSchema('novel-source', { version: 1, migrations: { 0: migrateNovelSourceV0toV1 } })
// video-updates：F2 日历 store 自带 state 内 schemaVersion 守卫（updates.ts ensureSchema），
// 信封层登记恒等迁移只为拿到降级备份/拒绝能力（设计：FEATURE-CW-CALENDAR-SOURCE-PROBE-DESIGN.md §2.5-6）。
// 注意：将来写真迁移时必须参考 payload 内的 schemaVersion 字段（存量 state 均带 schemaVersion:1）。
// 批次 F v2（status 字段）：真迁移仍在 ensureSchema（按 payload schemaVersion 补默认），
// 信封 0→2/1→2 均恒等——v1 存量在 hydrate 后首次 ensureSchema 时归一。
registerPersistSchema('video-updates', { version: 2, migrations: { 0: d => d, 1: d => d } })
