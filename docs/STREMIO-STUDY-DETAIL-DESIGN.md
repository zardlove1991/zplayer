# zplayer 持久化版本化 / 类型化 HttpError / adapter capabilities 实施级设计

> 依据：`docs/STREMIO-ARCHITECTURE-STUDY.md` §3/§4/§8/§9 的建议 1（剩余 now()）、2、3、5。
> 所有行号与结构均为 2026-09-09 在当前工作区（含未提交改动）实测。

---

## 一、背景与现状（全部读源码实测）

### 1.1 Pinia 持久化栈

- **插件**：`pinia-plugin-persistedstate` **3.2.3**（`pnpm-lock.yaml:12-14`，catalog `^3.2.3`），pinia 3.0.4。
- **v3.2.3 API 实测**（读 `node_modules/.pnpm/pinia-plugin-persistedstate@3.2.3_*/dist/index.d.ts` 与 `dist/index.js`）：
  - 钩子名是 **`beforeRestore` / `afterRestore`**（v4 才叫 beforeHydrate，本仓库用 v3，设计按 v3 写）；
  - `PersistedStateOptions`：`key` / `storage` / `paths` / `serializer{serialize,deserialize}` / `beforeRestore` / `afterRestore` / `debug`；
  - `createPersistedState(factoryOptions)` 工厂支持全局 `storage` / `serializer` / `beforeRestore` / `afterRestore`；`normalizeOptions`（dist L5-14）用 Proxy 做回退：**每店选项优先于工厂选项**；
  - 运行时关键语义（dist/index.js 行号）：
    - `hydrateStore`（L69-78）：`storage.getItem(key)` → **truthy 才** `$patch(serializer.deserialize(raw))`，整个包在 try/catch，异常仅 debug 输出。⇒ **getItem 返回 null = 干净跳过 hydrate；getItem 抛异常被吞**。
    - `persistState`（L79-87）+ `store.$subscribe(..., { detached: true })`（L125-132）：**store 任何状态变更都会 setItem 覆写整个键**。⇒ 「拒绝 hydrate」后只要 store 后来变了，原数据就被覆写 ⇒ 备份是必须品，不是可选项。
    - 默认 `key = store.$id`（L49）；默认导出就是 `createPersistedState()`（L138）。
- **三端接线（互不相同）**：
  - mobile：`apps/mobile/src/main.ts:27-34` — `createPersistedState({ storage: uni 适配对象 })`；
  - desktop：`apps/desktop/src/main.js:97-99` — `pinia.use(piniaPluginPersistedstate)` **默认插件**（直落 localStorage）；
  - **tv 也消费 shared store**：`apps/tv/src/main.js:63-65` — 同 desktop 默认插件（结论：三端都要接线，不止两端）。
- **每店选项的两个例外**（会绕过工厂级注入，设计必须处理）：
  - `packages/shared/src/music/pluginEngine/pluginStore.ts:372-375` — `persist: { key: 'zplayer-music-plugins', storage: localStorage }`，**写死 localStorage**（APP 逻辑层无 localStorage ⇒ 该 store 在 mobile APP 端今天就是静默不持久化）；
  - `packages/shared/src/music/stores/music.ts:261-265` — 每店自定义 `serializer`（进度截留 trick）。

### 1.2 持久化 store 规模

- `packages/shared/src` 共 **36 个 `defineStore`**，其中 **35 个持久化**：**26 个 `persist: true`** + **9 个 `persist: { paths/... }`**（audio-history:103、audio-subscription:198、comic-source-health:44、live/live-health:40、music/pluginEngine/pluginStore.ts:372、music/music.ts:261、novel-source-health:44、sync/store.ts:127、weather:39）；仅 `packages/shared/src/live/stores/epg.ts` 不走插件持久化（直接用 storage API）。
- 三个高风险 store 实测结构：
  - `packages/shared/src/video/stores/history.ts` — `episodeProgressMap?: Record<number, EpisodeProgress>`（L21-22，键是裸集数，**不带 playFlag**，与 upsert 的 `(id, siteId, playFlag)` 复合键不对齐）；`MAX_HISTORY = 500`（L26）截断在 upsert 内（L50-52）；`persist: true`（L80）。
  - `packages/shared/src/novel/stores/novel-source.ts` — `customRules: NovelSourceRule[]`（L13）；`importRules` 里 `rule.updatedAt || Date.now()`（L44）、`customRules.value[idx].updatedAt || 0`（L47）说明**存量规则可能缺 updatedAt**；`persist: true`（L92）。
  - `packages/shared/src/video/stores/site.ts` — `Site.updatedAt?: number` 是**可选**（L13）；`type` 是 8 值字符串联合（L8）；`persist: true`（L105）。
- **sync 不读裸存储键**：`packages/shared/src/sync/useSync.ts:13-43` 全部 import store composables 走 pinia state 上传 ⇒ **存储层的信封改造不影响 WebDAV/Gist 同步**。desktop `setPlatformStorage.getSync` 的 JSON.parse 失败回落原字符串兜底（`apps/desktop/src/main.js:77-93`）是**另一条消费路径，不与 persist 插件共享代码，不动**。

### 1.3 HTTP 错误现状

- 接口：`packages/shared/src/core/types.ts`（`HttpClient.get/post/request` L34-38、`PlatformHttp` L67-76）；注入点 `packages/shared/src/core/http.ts`（`setPlatformHttp` L10）；存储注入点 + 安全变体 `packages/shared/src/core/storage.ts`（`tryGetStorageSync`/`trySetStorageSync`/`hasPlatformStorage` L25-48，**工作区未提交新增，设计基于此现状**）。
- mobile `UniHttpClient`（`apps/mobile/src/api/http.ts:311-380`）：非 2xx **resolve 不 reject**（L362-371，仅 console.warn）；`fail` 回调 `reject(new Error(err.errMsg || 'Request failed'))`（L372-376）；APP UA 专用 `plusXhrRequest` 通道 reject `'Request timeout'`（L85）/`` `HTTP ${status}` ``（L101）/`'Request failed'`（L107）。
- desktop `FetchHttpClient`（`apps/desktop/src/api/http.ts:77-178`）：受限域走 `window.electronAPI.invoke('zplayer:fetch')`（L114-126）；主进程失败统一 `throw new Error(msg)`，其中 `AbortError → 'Request timeout'`（`apps/desktop/electron/main.js:529-532`），undici 的 cause 被丢弃；web fetch 路径用 `AbortController` 定时器（L129-130，**无用户 abort 路径 ⇒ AbortError 就等于超时**），非 2xx 照样 resolve（L154）。
- **adapter 的错误处理形态**（grep 全量）：video adapter 内只有 `catch {}` 吞异常和 `(e as Error)?.message` 拼日志（`t0-xml.ts:32`、`t1-json.ts:22/100/121`、`t3-alist.ts:23/80`、`t3-appys-v2.ts:26`）；调用侧 `useFilm.ts:54`（`catch { return [] }`）、`apps/mobile/src/composables/useSiteHealth.ts:33/47/57`（`errors.push(\`${(err as Error).message}\`)`）。**没有任何代码解析错误对象形态或对 message 做子串匹配** ⇒ 这决定了 B 章的兼容策略。

### 1.4 adapter 层现状

- `packages/shared/src/video/adapters/types.ts:45-51` — `ICmsAdapter` 五必选方法；`factory.ts` 按 `site.type` 分发 **8 个实现类**：`t0-xml` / `t1-json` / `t3-alist` / `t3-appys-v2` / `t4-catvod` / `t4-drpyjs0` / `t4-drpys` / `bilibili`（8 文件 + factory + types = 10 文件）。
- 已验证参照物：`packages/shared/src/novel/adapters/types.ts:127-173` — `INovelAdapter` 的 `capabilities: NovelCapabilities` + 全可选方法 + `NovelSiteDescriptor` 携带能力给 UI，仓库内已跑通的模式。
- **adapter 方法直接调用点全量清单**（step 2 的改动面）：

| 文件 | 调用点 |
|---|---|
| `packages/shared/src/video/composables/useFilm.ts:9/14/19/24/29` | 5 处（全部五方法） |
| `apps/desktop/src/views/Search.vue:112/150/156/179` | 直调 `currentAdapter.value.*`（search/getVideoList） |
| `apps/desktop/src/composables/usePlaybackSource.ts:54/72/123` | 自有 `PlaybackAdapterLike` 接口接 `getAdapter()` |
| `apps/mobile/src/pages-sub/detail/index.vue:152/235/420` | search / getVideoDetail / getPlayUrl |
| `apps/mobile/src/pages-sub/player/index.vue:266/499` | getPlayUrl ×2 |
| `apps/mobile/src/pages-sub/search/index.vue:184` | search |
| `apps/mobile/src/pages/index/index.vue:103/124` | getCategories / getVideoList |
| `apps/mobile/src/composables/useSiteHealth.ts:39/42/52` | getCategories / getVideoList / search |
| `apps/tv/src/composables/useSiteHealth.ts:19`（同款实现） | 同上 3 方法 |

合计约 **11 个文件、20 个方法调用点**。desktop 其余消费方（Player.vue:40、Search.vue:19-20、CacheAllButton.vue:24、EpisodeCacheButton.vue:25、main.js:127）全走 `useFilm()`，改 useFilm 一处即覆盖。

---

## 二、总体决策表

| # | 决策点 | 选择 | 一句话理由 |
|---|---|---|---|
| A1 | 版本化插入点 | **(a) 包装传给插件的 StorageLike** | 三端 StorageLike 都是 string 进出（唯一跨端统一契约）；插件运行时语义（null 跳过 hydrate、异常被吞）天然配合；每店 serializer（music.ts）与本方案正交 |
| A2 | 版本标记 | **信封 `{ __v, data }`，同键存储** | 原子（无跨键一致性）；`$patch` 不会把 `__v` 灌进 store state；sync 走 store state 不受影响 |
| A3 | 存量数据 | 无信封 = **v0** | 硬约束 |
| A4 | 未登记 store | **读写逐字节直通** | 零行为变化 |
| A5 | 降级 | payload `__v` > 代码版本 ⇒ **拒绝 hydrate（getItem 返 null）**+ error 日志 + `.bak-future-vN` 备份 | 插件每次变更覆写键，无备份 = 数据必丢 |
| A6 | 迁移前备份 | **写** `<key>.bak-v0`（同名覆盖，不堆积），不自动恢复 | 一次额外写，换可回滚 |
| B1 | HttpError 形态 | **`class HttpError extends Error` + `kind` 判别字段** | 现存全部 catch 是 `catch {}` 或读 `.message`，instanceof Error 成立 ⇒ 零破坏 |
| B2 | 判定诚实度 | timeout 可靠；cleartext-blocked 仅 APP+`http://` 高置信；**cors 枚举留位但 mobile 不产出**；其余 network | AGENTS 已证 errMsg 无原因可辨 |
| C1 | 收敛模式 | **novel 式 `CmsCapabilities`** | 仓库内已验证 |
| C2 | 路线 | 两步：先必填 `capabilities` 字段（9 文件），再方法可选 + 守卫（11 文件一个原子变更集） | 各步独立保持 tsc 绿 |
| D | 建议 1 剩余 now() | **本轮不做** | 无消费方不预建 |

---

## 三、A 章：持久化 store schema 版本化

### 3.1 目标

35 个持久化 store 获得版本概念与逐级迁移能力；**不改任何 store 本体**；未登记 store 零行为变化。

### 3.2 插入点对比与决策

| 方案 | 机制 | 结论 |
|---|---|---|
| **(a) StorageLike 包装器** | 包装传给 `createPersistedState({ storage })` 的对象，在 string↔storage 层做信封/迁移 | **采纳**。理由：① mobile 已传自定义 storage、desktop/tv 切工厂只需一行；② StorageLike 的 string 进出是三端唯一统一契约（`setPlatformStorage.getSync` 两端返回形态不同——mobile 返字符串、desktop JSON.parse 返对象——方案 (b) 若走注入存储就要先抹平这个差异）；③ 插件 L69-78 证实 getItem 返 null 即干净拒绝、异常被吞，降级策略可零侵入实现；④ 每店 serializer（music.ts）作用于 state↔string 层，与本方案正交，不会被绕过 |
| (b) 自定义插件 / 工厂 `beforeRestore` | hydrate 前改写存储 | 否。v3 的 beforeRestore 可放工厂级，但钩子里要**自己再解析一遍「插件会用哪个 storage」**（pluginStore 每店写死 localStorage 会绕过），与 (a) 相比是重复实现且多一次读改写往返 |
| (c) 每店 `persist.serialize/deserialize` | 35 个 store 各加配置 | 否。违反「不改 store 本体」约束，且 music.ts 已有每店 serializer 需逐个合并 |

### 3.3 版本标记设计：信封 `{ __v, data }`

三选一论证：

- **payload 内嵌 `__v` 进 state 对象**：否。插件 hydrate 走 `$patch(state)`（L73），`__v` 会变成 store state 的真实字段并被下次序列化写回——污染响应式状态，且与业务字段无隔离。
- **独立 meta key（`__v_history`）**：否。两条键无原子性——data 写成功、meta 写失败（uni storage 配额）即版本错位；任何按单键导出/复制的工具都会把版本弄丢。
- **信封 `{ __v, data }` 占原键**：**采纳**。单键原子；解信封发生在 StorageLike 层，插件看到的永远是裸 state 字符串，`$patch` 产物干净；`data` 与 `__v` 同生共死。

**硬约束的落地**：登记表 keyed by 存储 key（= store.$id，pluginStore 例外是 `'zplayer-music-plugins'`）。**只有登记了的 store 才走信封读写；未登记 store 的 getItem/setItem 原样直通**——这就是「未登记迁移的 store 必须零行为变化」的实现。存量的无信封 payload 对登记 store 一律视为 v0。

### 3.4 接口定义

新文件 1：`packages/shared/src/core/storage-schema.ts`（机制，零依赖）

```ts
// packages/shared/src/core/storage-schema.ts
export const PERSIST_VERSION_KEY = '__v'

/** 信封：登记 store 的持久化 payload 外壳。裸 payload（无信封）= v0 存量。 */
export interface PersistEnvelope { __v: number, data: unknown }

/** 迁移函数：输入任意旧结构，输出新结构。契约：纯函数、绝不 throw、输出 JSON-safe。 */
export type PersistMigration = (data: unknown) => unknown

export interface PersistSchemaEntry {
  /** 当前代码能理解的最高版本 */
  version: number
  /** migrations[n]: v n → v n+1。登记时必须连续覆盖 0..version-1（缺失时运行时 warn 并跳过该级）。 */
  migrations: Record<number, PersistMigration>
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const registry = new Map<string, PersistSchemaEntry>()

/** 登记一个 store 的 schema 版本与迁移链。只在「真要做结构演进」时登记。 */
export function registerPersistSchema(storeKey: string, entry: PersistSchemaEntry): void {
  registry.set(storeKey, entry)
}
export function getPersistSchema(storeKey: string): PersistSchemaEntry | undefined {
  return registry.get(storeKey)
}

/**
 * 版本化 StorageLike 包装器。
 * - 未登记 key：getItem/setItem 逐字节直通（零行为变化）。
 * - 已登记 key：读时识别裸 payload(v0)/信封，跑迁移链并写回信封；写时包信封。
 * - 降级（payload.__v > entry.version）：console.error + 备份 + 返回 null（插件侧 = 干净跳过 hydrate）。
 * - 损坏 payload（JSON.parse 失败）：已登记 key 备份 + error + 返 null（与现状「deserialize 抛异常被插件吞掉、store 落默认值」终态一致）；未登记 key 原样直通。
 */
export function createVersionedStorageLike(base: StorageLike): StorageLike

/** 纯逻辑入口（供单测直调）：对一段裸存储值做识别/迁移/拒绝，返回应交给插件的字符串。 */
export function migratePersistedRaw(
  storeKey: string,
  raw: string | null,
  io: { backup(key: string, value: string): void, writeBack(key: string, value: string): void },
): string | null
```

`createVersionedStorageLike` 内部把 base 的 getItem/setItem 适配成 `io.backup` / `io.writeBack`（各自 try/catch + `console.warn('[persist-schema] ...')`，配额失败不影响主流程）。

关键实现语义（伪码级规定）：

```
getItem(key):
  raw = base.getItem(key); if (raw == null) return null
  entry = registry.get(key); if (!entry) return raw            // 未登记：直通
  parsed = JSON.parse(raw) → 失败: backup(`${key}.bak-corrupt`), error, return null
  if (!isEnvelope(parsed)):                                     // 存量 v0
    backup(`${key}.bak-v0`, raw)
    data = runChain(parsed, 0, entry)                           // 逐级，单级失败保留原值 + warn
    writeBack(key, JSON.stringify({ __v: entry.version, data: data 本体 }))
    return JSON.stringify(data)                                 // 解包后交插件，默认 deserialize 可直接 parse
  if (parsed.__v > entry.version):                              // 降级拒绝
    backup(`${key}.bak-future-v${parsed.__v}`, raw); console.error(...); return null
  if (parsed.__v < entry.version):
    backup(`${key}.bak-v${parsed.__v}`, raw)
    data = runChain(parsed.data, parsed.__v, entry)
    writeBack(key, envelope(entry.version, data))
    return JSON.stringify(data)
  return JSON.stringify(parsed.data)                            // 同版本：解包直出

setItem(key, value):                                            // value = 插件 JSON.stringify(state)
  entry = registry.get(key)
  if (!entry) { base.setItem(key, value); return }              // 未登记：原样
  base.setItem(key, `{"__v":${entry.version},"data":${value}}`) // 字符串拼接，value 已是合法 JSON，免二次 parse
```

新文件 2：`packages/shared/src/core/persist-migrations.ts`（登记表 + 三个迁移实现）。`packages/shared/src/core/index.ts` 追加一行 `export * from './storage-schema'` 和一行副作用导入 `import './persist-migrations'`——**任何 import `@zplayer/shared/core` 的端都自动完成登记**，三个 main 不必各自记得。

### 3.5 三个高风险 store 的 v0→v1 迁移示例

```ts
// packages/shared/src/core/persist-migrations.ts

/** video/history v0→v1。
 * v0: episodeProgressMap: Record<number, {progress,duration}>（键无 playFlag，跨线路追剧串线）
 * v1: Record<string, {progress,duration,updatedAt}>，键 `${playFlag}::${epIndex}`
 */
export function migrateHistoryV0toV1(data: unknown): unknown {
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

/** novel-source v0→v1：纯数据规范化——给每条 customRule 补数值 updatedAt、丢弃缺 name/origin 的脏条目。
 * 消费侧（importRules L44-47 已容缺 updatedAt）零改动 ⇒ 可作为第一个真实启用的迁移。
 */
export function migrateNovelSourceV0toV1(data: unknown): unknown {
  if (!data || typeof data !== 'object') return data
  const rec = data as { customRules?: unknown }
  if (!Array.isArray(rec.customRules)) return data
  return {
    ...rec,
    customRules: rec.customRules.filter((r): r is Record<string, unknown> =>
      !!r && typeof r === 'object' && !!(r as any).name && !!(r as any).origin,
    ).map(r => ({ ...r, updatedAt: Number(r.updatedAt ?? 0) })),
  }
}

/** site v0→v1：sites[] 逐项——updatedAt 必填化（缺省补 0）+ 早期泛化 type 收敛（'t3'→'t3-alist'）。
 * 注意：消费侧若依赖旧行为需同步演进 ⇒ 本迁移与 store 侧结构变更同任务激活。
 */
export function migrateSiteV0toV1(data: unknown): unknown {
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

// 登记（每个 store 首次结构演进时加一组）：
registerPersistSchema('novel-source', { version: 1, migrations: { 0: migrateNovelSourceV0toV1 } })
// —— history / site 的登记随各自真实结构演进任务打开（迁移函数与单测本轮随机制交付）。
```

**数据格式示例（novel-source）**：

```
存量 v0（裸 payload，键 'novel-source'）：
{"customRules":[{"name":"某书源","origin":"https://a.com","rule":{...}}],"currentSourceKey":""}

升级后首次读取：备份键 'novel-source.bak-v0' = 原文；键被写回为信封 v1：
{"__v":1,"data":{"customRules":[{"name":"某书源","origin":"https://a.com","rule":{...},"updatedAt":0}],"currentSourceKey":""}}

此后每次 $subscribe 写入都是信封形态。
```

### 3.6 两端（+tv）接线

- **mobile** `apps/mobile/src/main.ts:28-34`：把现有 storage 对象包一层——

  ```ts
  import { createVersionedStorageLike } from '@zplayer/shared/core'
  pinia.use(createPersistedState({
    storage: createVersionedStorageLike({
      getItem: (key: string) => uni.getStorageSync(key) || null,
      setItem: (key: string, value: string) => uni.setStorageSync(key, value),
      removeItem: (key: string) => uni.removeStorageSync(key),
    }),
  }))
  ```

- **desktop** `apps/desktop/src/main.js:97-99`：`import piniaPluginPersistedstate from 'pinia-plugin-persistedstate'` 改为 `import { createPersistedState } from 'pinia-plugin-persistedstate'`（默认导出本就是 `createPersistedState()`，行为零差异），注册 `createPersistedState({ storage: createVersionedStorageLike(localStorageLike) })`。**main.js:77-93 的 setPlatformStorage 兜底逻辑不动**（另一条消费路径）。
- **tv** `apps/tv/src/main.js:63-65`：同 desktop。
- **例外修补**：`packages/shared/src/music/pluginEngine/pluginStore.ts:374` 删掉 `storage: localStorage` 一行（`key: 'zplayer-music-plugins'` 保留），让它落回工厂 storage。副作用说明：这同时修复了「该 store 在 mobile APP 端因 localStorage 不存在而静默不持久化」的存量 bug——属预期行为变化，登记版本化时一并覆盖。

### 3.7 边界情况

1. **降级后的覆写风险**：拒绝 hydrate 后 store 任何变更会覆写原键（插件 L125-132）——已用 `.bak-future-vN` 备份兜底；恢复方式 = 手工把备份写回键。文档记录，不做自动恢复。
2. **老二进制读新信封**：旧版 app 无解信封逻辑，`$patch({__v,data})` 会污染 state。无法从新代码侧修复（与 Stremio 同款边界），靠 `.bak` 人工恢复，列入「明确不做」。
3. **`paths` 白名单 store**（7+1 个）：pick 发生在 serialize 之前，StorageLike 层无感知，天然兼容。
4. **music.ts 每店 serializer**：作用于 state↔string 层，与包装器正交，不受影响。
5. **备份键**（`<key>.bak-*`）不在登记表 ⇒ 直通读写，永不参与迁移；插件也永不读它。
6. **`$hydrate()` 手动重放**（HMR 路径插件 L98-102）：同样经过包装器，迁移幂等（重复读已迁移信封直接解包）。
7. **迁移函数契约**：绝不 throw（内部对单条目 try/catch 跳过）、输出 JSON-safe；runChain 对缺失级别 warn + 原样透传。
8. **信封误判**：识别条件 = `__v` 为 number 且含 `data` 键。仅当某 store state 恰好长这样才误判——grep 现有 35 个 store 无此形态；如有顾虑可将键名换成 `__zpV`（机制层常量，一行改）。

### 3.8 测试计划

`packages/shared/src/core/__tests__/storage-schema.test.ts`（目录已有 `wbi-sign.test.ts` 先例；shared vitest 直跑 src）：

1. **legacy 无版本 hydrate**：登记 store + 裸 v0 payload → 返回迁移后解包字符串 + 信封写回 + `.bak-v0` 存在；**未登记 store 的裸 payload getItem/setItem 逐字节直通**（`JSON.parse` 结果 deep-equal 且字符串相等）。
2. **迁移链**：version=2、migrations{0,1} → v0 数据依次过两级；单级 throw 时保留原值继续；信封 v1 数据只跑第二级。
3. **降级拒绝**：payload `__v = version+1` → 返回 null + `.bak-future-vN` 写入 + console.error 被 spy。
4. **损坏 payload**：非 JSON → 登记 key 返 null + `.bak-corrupt`；未登记 key 原样返回。
   追加：`setItem` 信封包裹 / 未登记直通；备份同名覆盖不堆积。

手工演练（每端一次）：用旧构建写入 legacy 数据 → 新构建启动 → 断言数据 hydrate 正确、键变信封、备份存在。

### 3.9 改动文件清单

| 文件 | 变更 |
|---|---|
| `packages/shared/src/core/storage-schema.ts` | 新建（机制） |
| `packages/shared/src/core/persist-migrations.ts` | 新建（登记表 + 3 个迁移） |
| `packages/shared/src/core/index.ts` | +2 行（barrel 导出 + 副作用登记） |
| `packages/shared/src/core/__tests__/storage-schema.test.ts` | 新建（四类用例） |
| `apps/mobile/src/main.ts:28-34` | storage 包装 |
| `apps/desktop/src/main.js:97-99` | 切 `createPersistedState` + 包装 localStorage |
| `apps/tv/src/main.js:63-65` | 同 desktop |
| `packages/shared/src/music/pluginEngine/pluginStore.ts:374` | 删 `storage: localStorage` 一行 |

### 3.10 实施顺序与风险

顺序：① 机制 + 单测（纯增量，tsc/test 绿）→ ② mobile 接线（H5 手测 legacy 升级路径）→ ③ desktop/tv 接线 + pluginStore 一行 → ④ 登记第一个真实迁移（novel-source）。
风险：降级覆写（已备份缓解）；desktop/tv 从默认插件切工厂（默认导出即空参工厂，零语义差）；uni storage 大 value 写回（信封只多一层对象，500 条 history 本就现状存取）。

---

## 四、B 章：类型化 HttpError

### 4.1 目标与兼容决策

判别联合语义 + **不破坏任何现存 catch 路径**。形态对比：

- 裁判联合对象（`{kind:...}` 裸对象 reject）：否——`instanceof Error` 不成立，任何读 `.message` 的现存代码拿到 undefined。
- 每种 kind 一个子类：否——五个类换来的收窄收益用「单类 + kind 字段 + 类型守卫」即可拿到。
- **采纳：`class HttpError extends Error`，附加 `kind/url/status/raw` 字段**。现存兼容性证据：所有 adapter/调用侧要么 `catch {}` 吞掉（t1-json.ts:100 等），要么读 `(e as Error).message`（useSiteHealth.ts:33/47/57、t3-alist.ts:80）——`instanceof Error` 为真、`.message` 有值，**零破坏**；且全仓 grep 无任何 `.message.includes('timeout')` 形态解析，不存在依赖旧 message 文本的逻辑。非 2xx 今天就 resolve 不 reject（mobile L362-371 / desktop L154），`kind:'http'` 只出现在本来就有 reject 的路径（plusXhr L101、IPC 语义错），**不新增任何 reject 行为**。

### 4.2 接口定义

新文件 `packages/shared/src/core/http-error.ts`（经 `core/index.ts` barrel 导出）：

```ts
// packages/shared/src/core/http-error.ts
export type HttpErrorKind = 'cleartext-blocked' | 'cors' | 'timeout' | 'http' | 'network'

export interface HttpErrorShape {
  kind: HttpErrorKind
  url: string
  status?: number   // 仅 kind 'http'
  raw?: string      // 平台原始错误文本（errMsg / TypeError message / IPC message），永不丢失
}

export class HttpError extends Error {
  readonly kind: HttpErrorKind
  readonly url: string
  readonly status?: number
  readonly raw: string
  constructor(shape: HttpErrorShape, message?: string)
  /** 未知异常统一兜底为 network（raw 保留原 message）；已是 HttpError 则原样返回。 */
  static from(err: unknown, url: string): HttpError
  /** 日志一行可判读：{ kind, url, status, raw } */
  toLogObject(): { kind: HttpErrorKind, url: string, status?: number, raw: string }
}

export function isHttpError(err: unknown): err is HttpError
/** 健康检查等直接拼展示文案：'[cleartext-blocked] http://… （APP 端明文 HTTP 被系统拦截）' */
export function describeHttpError(err: unknown): string
```

`message` 默认格式：`[<kind>] <method?> <url>` + `status?` + `raw` 摘要——`UniHttpClient` 现在 fail 回调里的 `console.error('[http-fail] ... → ${err.errMsg}')`（mobile http.ts:374）升级为打 `toLogObject()`。

### 4.3 判定规则（诚实标注置信度）

**UniHttpClient**（`apps/mobile/src/api/http.ts`）——抽出纯函数便于单测：

```ts
// mobile http.ts 导出（平台无关，vitest 直测）
export function classifyUniRequestError(errMsg: string, url: string, isAppPlatform: boolean): HttpErrorShape
```

| 输入形态 | kind | 置信度 |
|---|---|---|
| errMsg 含 `timeout`（uni 全平台超时 = `request:fail timeout`） | `timeout` | **可靠** |
| `request:fail` 开头 + url 以 `http://` 开头 + **仅 APP 构建**（`isAppPlatform`，由 `#ifdef APP-PLUS` 分支注入） | `cleartext-blocked` | 高置信（AGENTS 已证 ATS/cleartext 拦截就是无因 `request:fail`）；H5 直连 `http://` 会撞 CORS/DNS，**H5 一律不适用此规则** |
| `request:fail` + `https://`、或 H5 的 `request:fail` | `network` | 诚实归网络——H5 的 CORS（uni 走 XHR onerror 无 reason）与 APP 的 DNS 失败 errMsg 不可区分 |
| plusXhr 通道：`'Request timeout'` / `` `HTTP ${status}` `` / 其他 | `timeout` / `http`+status / `network` | 可靠（自家代码产的 message） |

**`cors` 枚举本轮不产出**（保留给 desktop web fetch 与未来 H5 fetch 化使用）——这是刻意的诚实：AGENTS 的排查经验表明「看起来像 CORS 的」在 H5 XHR 上无法机器判定，乱标比不标更误导。

**desktop FetchHttpClient**（`apps/desktop/src/api/http.ts`）：

```ts
export function classifyFetchRejection(err: unknown, url: string): HttpErrorShape
```

| 输入 | kind | 依据 |
|---|---|---|
| `DOMException`，`name === 'AbortError'`（web fetch 路径） | `timeout` | L129-130 定时器 abort，该路径无用户 abort，AbortError ≡ 超时 |
| web fetch `TypeError`（'Failed to fetch'） | `network`（raw 保留） | Electron 渲染层已由 session 注 CORS 头，剩余即真网络失败 |
| IPC 路径 reject，message `'Request timeout'` | `timeout` | `electron/main.js:530` 显式映射 |
| IPC 路径其他 Error（undici `fetch failed` 等） | `network` | main 丢弃 cause，DNS/拒连不可分——诚实标注 |
| 兜底（含 `'仅支持 http/https URL'` 语义错） | `network` + raw | 统一契约，原始文案不丢 |

包装点（仅 4 处 reject/throw 语句）：mobile http.ts:375（fail 回调）、85/101/107（plusXhr 三个 reject）、desktop fetchRequest 的 IPC 分支（L114-126 外层）与 web fetch try/catch（L129-158）。`request()` 对外契约不变（reject Error）。

### 4.4 受益点（本轮只接一个）

`apps/mobile/src/composables/useSiteHealth.ts:33/47/57` 与 tv 同款文件：`(err as Error).message` 换成 `describeHttpError(err)`——健康检查面板从「adapter: request:fail」变成「search: [cleartext-blocked] http://xxx （明文 HTTP 被系统拦截）」，AGENTS 那套人工 grep `http://` 的诊断流程在 UI 上直接可读。`useFilm.ts` 的 `catch { return [] }` 等**全部不动**。

### 4.5 测试计划

- `packages/shared/src/core/__tests__/http-error.test.ts`：构造/message 格式/`from` 幂等与兜底/`isHttpError`/`describeHttpError`。
- `apps/mobile/src/api/__tests__/http-error.test.ts`：`classifyUniRequestError` 表驱动，覆盖 mock `uni.request` 的全部 errMsg 形态——`request:fail timeout`、`request:fail` + `http://`（APP 与 H5 两分支）、`request:fail` + `https://`、success 非 2xx（断言仍 resolve）；**注意 `apps/mobile/vitest.config.ts:10-13` 的 include 是白名单，需加一行 `'src/api/__tests__/**/*.test.ts'`**。
- `apps/desktop/src/api/__tests__/http-error.test.ts`（desktop vitest 默认含全 src，无需改配置）：`classifyFetchRejection` 表驱动——AbortError / TypeError / `'Request timeout'` / 其他 Error / 非 Error 值。

### 4.6 改动文件清单

`packages/shared/src/core/http-error.ts`（新）、`core/index.ts`（+1 行）、`core/__tests__/http-error.test.ts`（新）、`apps/mobile/src/api/http.ts`（classify 函数 + 4 个 reject 包装）、`apps/desktop/src/api/http.ts`（同）、`apps/mobile/src/composables/useSiteHealth.ts`（3 处文案）、`apps/tv/src/composables/useSiteHealth.ts`（3 处文案）、`apps/mobile/vitest.config.ts`（+1 include）、两个测试文件。

实施顺序：① shared 类型 + 单测 → ② mobile client 接线 + 单测 → ③ desktop client 接线 + 单测 → ④ site-health 文案（唯一消费方）。风险极低：新增类型 + reject 处包装，唯一行为变化是错误对象的 message 文本更可读（无代码依赖旧文本，已 grep 证实）。

---

## 五、C 章：ICmsAdapter 向 capabilities 收敛

### 5.1 目标

照 novel 模式（`novel/adapters/types.ts:127-173`）让「加能力」从「改接口 + 改 8 个 adapter + 改全部调用点」变成「加一个可选字段」。**不做** `resource(path)` 完全泛化——理由一句话：字符串判别 key 会把 `getVideoDetail(): Promise<CmsVideoDetail>` 这种每方法独立返回类型的静态保障退化成 `Promise<unknown>` + 调用侧手写断言（study §8 建议 3 已论证，不再重复）。

### 5.2 接口定义

```ts
// packages/shared/src/video/adapters/types.ts 追加
export interface CmsCapabilities {
  categories: boolean
  list: boolean
  detail: boolean
  playUrl: boolean
  search: boolean
  // 后续新能力只加可选字段，不改任何已有 adapter：
  danmaku?: boolean
  qualities?: boolean
}

export function fullCmsCapabilities(): CmsCapabilities {
  return { categories: true, list: true, detail: true, playUrl: true, search: true }
}
```

### 5.3 两步走路线（每步构建保持绿）

**Step 1（纯增量，独立可上线）**

- `types.ts`：`ICmsAdapter` 加必填 `readonly capabilities: CmsCapabilities`。方法签名一个不动。
- 8 个 adapter 类各加一行 `readonly capabilities = fullCmsCapabilities()`（个别有已知短板的可如实改字段值，但行为不变——当前 8 类五方法全实现，默认全 true 与事实一致）。
- 触碰文件：**9 个**（types.ts + t0-xml / t1-json / t3-alist / t3-appys-v2 / t4-catvod / t4-drpyjs0 / t4-drpys / bilibili）。factory.ts、useFilm、useSource、全部页面 **零改动** ⇒ tsc 必绿。
- 消费方从第一天就能读 `adapter.capabilities`（UI 徽标、健康检查预判），无需等 step 2。

**Step 2（方法改可选 + 统一降级，一个原子变更集）**

- `types.ts`：五方法加 `?`。此刻 TS 会让全部直接调用点报错——**报错清单就是改动清单**（§1.4 实测的 20 个调用点）：
  - `useFilm.ts`（5 处）：守卫统一收口——`async function search(kw, page) { const a = currentAdapter.value; if (!a?.capabilities.search || !a.search) return null; return a.search(kw, page) }`，其余四个同构。走 useFilm 的 desktop Player.vue / Search.vue 主路径 / 缓存按钮 / petBridge 自动获得降级。
  - 直调点守卫（capabilities + 方法存在双检查）：desktop `Search.vue:112/150/179`（或改走 useFilm）、desktop `usePlaybackSource.ts`（自有 `PlaybackAdapterLike` 的对应方法签名需同步改可选或守卫后调用）、mobile `detail/index.vue:152/235/420`、`player/index.vue:266/499`、`search/index.vue:184`、`index/index.vue:103/124`。
  - 两端 `useSiteHealth.ts`：**capabilities 的第一个能力级受益方**——`capabilities.list === false` 直接记「不支持」不发起请求（P1 注释里"测 list + search 两能力"升级为按声明预判）。
- 触碰文件：**11 个**（types + useFilm + Search.vue + usePlaybackSource + 4 个 mobile 页面 + 2 个 useSiteHealth）。
- 保持绿的顺序：**Step 2 无法再拆**——方法改可选后所有调用点同批编译错，必须一个变更集内改完（全局 `pnpm typecheck` 绿 = 完成判据）。这正是先跑 Step 1 一版的原因：把「加字段」的低风险收益与「改签名」的一次性成本分开。
- Step 2 后新增能力（如弹幕）：可选字段 `danmaku?: boolean` + 实现方按需加 `fetchDanmaku?()` 方法 + 调用方 `adapter.capabilities.danmaku && adapter.fetchDanmaku?.(...)`——**零个旧 adapter 被迫改动**。

### 5.4 边界情况

1. desktop `usePlaybackSource.ts:54` 的 `PlaybackAdapterLike` 是结构子集接口：ICmsAdapter 方法改可选后，`getPlayUrl?` 类型（含 undefined）不再满足其非可选签名——必须同批调整（守卫后调用或签名加 `?`）。
2. `useSource.ts` 只做 `createAdapter` 不调方法，两步都不用改。
3. 测试 mock：`packages/shared/src/video/__tests__/local-tvbox.test.ts:41` 走真 factory，不受影响；Step 1 后新增的手写 mock 对象需补 `capabilities` 字段（grep 测试目录确认当前无手写 ICmsAdapter mock）。
4. capabilities 声明与实际能力漂移的防 rogue：`useSiteHealth` 的实测结果天然是校验器（声明 detail=false 但实现存在 → 无害；声明 true 但请求 404 → 健康检查暴露），不另建机制。

### 5.5 测试计划

- Step 1：`packages/shared/src/video/__tests__/capabilities.test.ts`——8 个实现类的 capabilities 均为五必选 true 的对象；`fullCmsCapabilities()` 返回全新对象（不可变防共享引用）。
- Step 2：useFilm 守卫单测——capabilities.search=false 或方法缺失时返回 null/[] 不抛；site-health 对不支持能力的 store 跳过请求（mock adapter 断言零调用）。

---

## 六、明确不做清单

1. **建议 1 剩余的 `now()` 时间注入**：本轮不做——AGENTS 里签名过期/lastSyncedAt/catchup 全是「不在这次改」方向，无消费方不预建死代码；等第一个真实消费方（IPTV `lastSyncedAt`）落地时按 study §8 的 `PlatformEnv` 草案加，纯增量半天。
2. **`resource(path)` 完全泛化**：TS 字符串 key 丢每方法返回类型的静态保障。
3. **pinia-plugin-persistedstate 升 v4**：钩子改名（beforeRestore→beforeHydrate）、paths→pick/omit 破坏面大，3.2.3 完全满足本设计。
4. **旧二进制读新信封数据的兼容**：旧代码无解信封逻辑，无法从新代码侧修复；缓解 = `.bak` 备份可人工恢复。
5. **改 36 个 store 本体加版本字段**：机制必须在插件层，store 零改动。
6. **未登记 store 的写入信封化**：保持直通，守住「零行为变化」。
7. **mobile 端 `cors` kind 的产出**：uni H5 XHR 无法可靠区分 CORS 与网络失败，乱标误导排查。
8. **capabilities 与 `useFilm` 之外的调用方强制迁移**：desktop `usePlaybackSource` 只做签名兼容，不重构。

---

## 七、验收标准

**A**
- [ ] 36 个 store 本体文件零 diff（`git diff --stat packages/shared/src/*/stores/` 仅 pluginStore.ts:374 一行）。
- [ ] shared 单测四类用例（legacy 无版本 hydrate / 迁移链 / 降级拒绝 / 损坏 payload + 未登记直通）全绿。
- [ ] 手工演练：三端各自「旧构建写 legacy → 新构建读」后数据完整、键变信封、`<key>.bak-v0` 存在。
- [ ] novel-source 登记迁移后：缺 updatedAt 的存量规则补 0、缺 name/origin 的脏条目被清、`importRules` 行为不变。
- [ ] 三端 `pnpm dev` 正常登录/播放/收藏，WebDAV 同步往返一次数据一致（sync 走 store state，不受信封影响）。

**B**
- [ ] `pnpm --filter @zplayer/mobile test`、desktop vitest、shared vitest 全绿（含 classify 两张表驱动用例）。
- [ ] APP 真机访问一个 `http://` 明文源，site-health 面板出现 `[cleartext-blocked]` 文案；https 源超时显示 `[timeout]`。
- [ ] 全仓 grep 确认无任何代码依赖旧错误 message 子串（改造前已证不存在，验收时复核）。

**C**
- [ ] Step 1 合入后 `pnpm typecheck` 绿、`pnpm --filter @zplayer/mobile verify:ploader` 不受影响、8 adapter 各带 capabilities。
- [ ] Step 2 合入后全局 typecheck 绿；构造一个 `capabilities.search=false` 的 stub adapter，搜索页与聚合搜索不抛错返回空。
- [ ] 新增一个只在 bilibili 实现的方法（如弹幕）时，diff 不触碰其余 7 个 adapter 文件（用一次演练验证收敛目标达成）。

**全局**
- [ ] `pnpm lint` / `pnpm typecheck` / `pnpm test` 三管道绿；不引入任何新依赖；不做任何 git commit 操作。
