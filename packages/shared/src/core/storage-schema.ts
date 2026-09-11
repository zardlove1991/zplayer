// packages/shared/src/core/storage-schema.ts
// 持久化 store schema 版本化机制（设计：docs/STREMIO-STUDY-DETAIL-DESIGN.md §3）。
// 在 pinia-plugin-persistedstate（v3.2.3）的 StorageLike 层做信封 { __v, data }：
// - 未登记 key：读写字节直通（34+ 个存量 store 零行为变化）
// - 已登记 key：读时识别「裸 payload（= v0 存量）/ 信封」，跑迁移链并写回信封；写时包信封
// - 降级（payload.__v > 登记版本）：拒绝 hydrate（getItem 返回 null ⇒ 插件干净跳过）+ error 日志 + 备份
//
// 为什么备份是必须品：插件对 store 任何状态变更都会 setItem 覆写整个键（$subscribe detached），
// 「拒绝 hydrate」后一旦 store 变了原文就没了——所以备份不是可选优化。

export const PERSIST_VERSION_KEY = '__v'

/** 信封：已登记 store 的持久化 payload 外壳。裸 payload（无信封）= v0 存量。 */
export interface PersistEnvelope {
  [PERSIST_VERSION_KEY]: number
  data: unknown
}

/** 迁移函数契约：纯函数、绝不 throw（内部自容错）、输出 JSON-safe。 */
export type PersistMigration = (data: unknown) => unknown

export interface PersistSchemaEntry {
  /** 当前代码能理解的最高版本 */
  version: number
  /** migrations[n]: v n → v n+1。应连续覆盖 0..version-1；缺失的级别运行时 warn 并跳过。 */
  migrations: Record<number, PersistMigration>
}

/** 与 pinia-plugin-persistedstate 的 storage 选项兼容的最小接口（string 进出）。 */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const registry = new Map<string, PersistSchemaEntry>()

/**
 * 登记一个 store 的 schema 版本与迁移链。只在「真要做结构演进」时登记，登记即启用信封读写。
 * 两条约束：
 * 1. 该存储键必须用默认 serializer（自定义 serializer 的 store 不要登记，信封拼接会失效）；
 * 2. 登记前确认该键没有绕过 pinia 的裸读消费方（如 desktop pet 窗口裸读 ai/weather 键的先例）
 *    ——裸读方拿到的是信封对象而非裸 state。
 */
export function registerPersistSchema(storeKey: string, entry: PersistSchemaEntry): void {
  registry.set(storeKey, entry)
}

export function getPersistSchema(storeKey: string): PersistSchemaEntry | undefined {
  return registry.get(storeKey)
}

/** 测试辅助：清空登记表（生产代码勿用）。 */
export function resetPersistSchemaRegistryForTest(): void {
  registry.clear()
}

function isEnvelope(parsed: unknown): parsed is PersistEnvelope {
  return !!parsed
    && typeof parsed === 'object'
    && typeof (parsed as Record<string, unknown>).__v === 'number'
    && 'data' in (parsed as Record<string, unknown>)
}

/** 逐级迁移。单级缺失/抛错都保留当前值继续（数据能救多少救多少，不因一级失败全弃）。 */
function runChain(storeKey: string, data: unknown, fromVersion: number, entry: PersistSchemaEntry): unknown {
  let current = data
  for (let v = fromVersion; v < entry.version; v++) {
    const migrate = entry.migrations[v]
    if (!migrate) {
      console.warn(`[persist-schema] ${storeKey}: 缺少 v${v}→v${v + 1} 迁移函数，跳过该级`)
      continue
    }
    try {
      current = migrate(current)
    } catch (e) {
      console.warn(`[persist-schema] ${storeKey}: 迁移 v${v}→v${v + 1} 抛错，保留该级原值继续`, e)
    }
  }
  return current
}

/** 迁移/拒绝判定所需的副作用出口（备份/写回），由包装器适配到具体 storage。 */
export interface PersistRawIO {
  backup(key: string, value: string): void
  writeBack(key: string, value: string): void
}

/**
 * 纯逻辑入口（供单测直调）：对一段裸存储值做识别/迁移/拒绝，
 * 返回应交给 persist 插件的字符串（null = 干净跳过 hydrate）。
 */
export function migratePersistedRaw(storeKey: string, raw: string | null, io: PersistRawIO): string | null {
  if (raw == null) return null
  const entry = registry.get(storeKey)
  if (!entry) return raw // 未登记：逐字节直通

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    io.backup(`${storeKey}.bak-corrupt`, raw)
    console.error(`[persist-schema] ${storeKey}: 存储内容不是合法 JSON，已备份 .bak-corrupt 并跳过本次 hydrate`)
    return null
  }

  if (!isEnvelope(parsed)) {
    // 存量裸 payload = v0
    io.backup(`${storeKey}.bak-v0`, raw)
    const data = runChain(storeKey, parsed, 0, entry)
    io.writeBack(storeKey, JSON.stringify({ __v: entry.version, data }))
    return JSON.stringify(data)
  }

  if (parsed.__v > entry.version) {
    io.backup(`${storeKey}.bak-future-v${parsed.__v}`, raw)
    console.error(
      `[persist-schema] ${storeKey}: 存储版本 v${parsed.__v} 高于当前代码 v${entry.version}（降级运行），`
      + `拒绝 hydrate 防止旧代码错读新结构；原文已备份 .bak-future-v${parsed.__v}`,
    )
    return null
  }

  if (parsed.__v < entry.version) {
    io.backup(`${storeKey}.bak-v${parsed.__v}`, raw)
    const data = runChain(storeKey, parsed.data, parsed.__v, entry)
    io.writeBack(storeKey, JSON.stringify({ __v: entry.version, data }))
    return JSON.stringify(data)
  }

  return JSON.stringify(parsed.data)
}

/**
 * 版本化 StorageLike 包装器：包住传给 createPersistedState({ storage }) 的对象。
 * 备份/写回失败（配额满等）只 warn 不影响主流程。
 */
export function createVersionedStorageLike(base: StorageLike): StorageLike {
  const safe = (fn: () => void, what: string): void => {
    try {
      fn()
    } catch (e) {
      console.warn(`[persist-schema] ${what} 失败（存储满/不可用？），不影响主流程`, e)
    }
  }
  return {
    getItem: (key: string) => {
      let raw: string | null = null
      try {
        raw = base.getItem(key)
      } catch {
        return null
      }
      return migratePersistedRaw(key, raw, {
        backup: (bk, v) => safe(() => base.setItem(bk, v), `写备份 ${bk}`),
        writeBack: (k, v) => safe(() => base.setItem(k, v), `迁移写回 ${k}`),
      })
    },
    setItem: (key: string, value: string) => {
      const entry = registry.get(key)
      if (!entry) {
        base.setItem(key, value)
        return
      }
      // 字符串拼接免二次 parse：value 来自插件默认 JSON.stringify(state)，已是合法 JSON。
      // 约束：登记信封的 store 必须用默认 serializer（自定义 serializer 的 store 不要登记）。
      base.setItem(key, `{"__v":${entry.version},"data":${value}}`)
    },
    removeItem: (key: string) => base.removeItem(key),
  }
}
