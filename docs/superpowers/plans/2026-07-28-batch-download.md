# 视频缓存多集批量下载 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 详情页「批量下载」多选 + 缓存页 ShowCard「继续下载」补全,集级 3 并发 worker pool,预创建 `queued` entry,支持取消 / WiFi 协同 / reconcile 清理。

**Architecture:** `useVideoCache` 加 `batchDownload` worker pool(模块级 per-show controller Map),`download()` 加 `skipWifiCheck` 参数复用现有 early-return/upsert/catch,`CacheStatus` 加 `'queued'`,UI 层(详情页多选 / ShowCard 按钮 / CacheItem 适配)消费 `ShowAgg.queuedEpisodes`。spec:`docs/superpowers/specs/2026-07-28-batch-download-design.md`。

**Tech Stack:** uni-app (Vue 3 + Vite) + Pinia + wot-design-uni + vitest。

**测试策略:** 本功能深度依赖 uni-app 运行时(`uni.showModal` / `uni.onNetworkStatusChange` / `downloadQueue` / `plus.io`),自动测试需大量 mock 且价值低(spec 验证清单明确"首版以手动验证为主")。plan 以「实现 + `pnpm build:h5` 语法校验 + 真机手动验证」为主,不为集成逻辑强写 mock 测试。

**用户偏好(重要,覆盖 skill 默认):**
- **不 commit** —— 每个 task 完成后**不要** `git commit`,全部 task 完成后由用户统一提交。plan 因此省略每 task 的 commit step。
- 中文 commit message(最后统一提交时用)。
- 实现阶段**不做 `pnpm type-check`**(噪音大),验证用 `pnpm build:h5` + 真机。

---

## File Structure

| 文件 | 责任 | 改动 |
|---|---|---|
| `src/stores/video-cache.ts` | `CacheStatus` 加 `'queued'`(底层类型,其他依赖) | 改 |
| `src/composables/useVideoCache.ts` | `ensureWifiConfirmed` / `download` 加 `skipWifiCheck` / `batchDownload` worker pool / `cancelBatch` / `cancelAllBatches` / `isBatchRunning` / `resumeShow` 改造 / `ShowAgg.queuedEpisodes` / `shows` 聚合 / 导出 | 改(核心) |
| `src/App.vue` | reconcile 快路径清理 queued + scope B 回调加 `cancelAllBatches` | 改 |
| `src/pages-sub/my-video-cache/components/CacheItem.vue` | 二级页 queued 适配(statusMeta + tag + foot 只读 + pulse) | 改 |
| `src/pages-sub/my-video-cache/components/ShowCard.vue` | statusMeta queued + 取消/继续按钮 | 改 |
| `src/pages-sub/detail/index.vue` | 批量入口 + 多选模式 + 底部操作栏 + cacheIconFor queued | 改(最大) |

**Task 依赖顺序**:T1(类型)→ T2(download 参数)→ T3(batchDownload)→ T4(resumeShow + ShowAgg)→ T5(reconcile)→ T6(scope B)→ T7(CacheItem)→ T8(ShowCard)→ T9(detail)。底层先于 UI。

---

### Task 1: `CacheStatus` 加 `'queued'` 状态

**Files:**
- Modify: `src/stores/video-cache.ts:8-13`

- [ ] **Step 1: 加 `'queued'` 到 CacheStatus**

打开 `src/stores/video-cache.ts`,找到 `CacheStatus` type(line 8-13):

```ts
export type CacheStatus =
  | 'downloading'
  | 'completed'
  | 'partial'
  | 'corrupted'
  | 'failed'
```

末尾加 `| 'queued'`:

```ts
export type CacheStatus =
  | 'downloading'
  | 'completed'
  | 'partial'
  | 'corrupted'
  | 'failed'
  | 'queued'
```

- [ ] **Step 2: 验证语法**

Run: `pnpm build:h5`
Expected: 构建成功(新增 union 成员不影响现有代码)

**说明**:`CachedEpisode` interface 字段不变;`pinia-plugin-persistedstate` 序列化整个 entries,`'queued'` 只是 string 字面量,老持久化数据无此值不影响。无需迁移。

---

### Task 2: `ensureWifiConfirmed` helper + `download` 加 `skipWifiCheck`

**Files:**
- Modify: `src/composables/useVideoCache.ts`(`useVideoCache()` 内,download 函数 line 80-197)

- [ ] **Step 1: 新增 `ensureWifiConfirmed` helper**

在 `useVideoCache()` 函数内、`download()` 函数(line 80)**之前**插入:

```ts
/**
 * scope A 流量保护一次确认。返回 true=允许下载(WiFi / 开关 OFF / 移动网络已确认);
 * false=用户取消。批量入口(详情页 / ShowCard)调一次,之后逐集 download 走 skipWifiCheck。
 */
async function ensureWifiConfirmed(): Promise<boolean> {
  const settingStore = useSettingStore()
  if (!settingStore.wifiOnlyDownload) return true
  const networkType = await getCurrentNetworkType()
  if (!isMetered(networkType)) return true
  const { confirm } = await uni.showModal({
    title: '当前使用移动网络',
    content: '下载将消耗较多流量,是否继续?',
    confirmText: '继续下载',
    cancelText: '取消',
  })
  return confirm
}
```

`useSettingStore` / `getCurrentNetworkType` / `isMetered` 已在文件顶部 import(line 18 / 50),无需新增 import。

- [ ] **Step 2: `download` 加 `skipWifiCheck` 参数,scope A 改用 helper**

找到 `download()`(line 80)。**原签名**(line 80):
```ts
async function download(input: DownloadInput): Promise<{ ok: true } | { ok: false; reason: string }> {
```
**改为**:
```ts
async function download(
  input: DownloadInput,
  opts?: { skipWifiCheck?: boolean },
): Promise<{ ok: true } | { ok: false; reason: string }> {
```

**原 scope A 块**(line 83-111,从 `// === scope A: WiFi-only` 注释到 `// === scope A 结束 ===`)整段替换为:
```ts
  // === scope A: WiFi-only 流量保护(批量场景 skipWifiCheck:true 跳过,由入口 ensureWifiConfirmed 兜一次) ===
  if (!opts?.skipWifiCheck) {
    if (!await ensureWifiConfirmed()) {
      return { ok: false, reason: '用户已取消' }
    }
  }
  // 防御性 resume(scope B 用 cancel 不清 queue.paused,但 pause 粘性会让 tick 不拉 job → 卡死)
  downloadQueue.resume()
  // === scope A 结束 ===
```

`download()` 主体(line 113-197 的 checkDiskBeforeDownload / early-return / detectCacheType / upsert / downloadM3U8/downloadHtml / catch)**零改动**。

- [ ] **Step 3: 验证语法 + 单集下载回归**

Run: `pnpm build:h5`
Expected: 构建成功

手动验证(真机 APP 端,确认 scope A 行为不变):
- WiFi 点单集下载(开关 ON)→ 不弹窗,正常下载
- 4G 点单集下载(开关 ON)→ 弹窗「当前使用移动网络」,确认=继续,取消=不下载
- 关闭开关后 4G 点下载 → 不弹窗

**说明**:`onCacheEpisode`(detail line 195)调 `cache.download({...})` 不传 opts → `skipWifiCheck` undefined → 走 `ensureWifiConfirmed`,与原 scope A 行为一致。

---

### Task 3: `batchDownload` worker pool + per-show controller + 取消 API

**Files:**
- Modify: `src/composables/useVideoCache.ts`(模块级 batchStates + 函数体内新增函数 + return 导出)

- [ ] **Step 1: 模块级 `BatchController` / `batchStates` / `showKeyOf`**

在 `src/composables/useVideoCache.ts` **模块级**(即 `export function useVideoCache() {` **之外**,与文件末尾的 `fetchPlayText` / `ShowAgg` 等模块级声明同层,约 line 590 附近)插入:

```ts
/** per-show 批量任务控制器。 */
interface BatchController {
  cancelled: boolean
  cancel: (reason?: 'user' | 'wifi') => void
}

/**
 * per-show 批量任务控制器。showKey = `${siteId}::${videoId}`
 * ⚠️ 必须是模块级(useVideoCache 函数体外):App.vue / detail / ShowCard 各自调
 * useVideoCache() 拿到不同函数实例,但 batchStates 跨调用共享,才能让 cancelAllBatches
 * (App.vue 调)操作到 batchDownload(detail 注册)的 controller。
 */
const batchStates = new Map<string, BatchController>()

function showKeyOf(siteId: string, videoId: string): string {
  return `${siteId}::${videoId}`
}
```

⚠️ 这三个声明**不能**放 `useVideoCache()` 函数内(否则每次调用工厂函数新建 Map,跨调用不共享 → 取消失效)。

- [ ] **Step 2: 函数体内新增 `isBatchRunning` / `batchDownload` / `cancelBatch` / `cancelAllBatches`**

在 `useVideoCache()` 函数内(与 `download` / `resumeShow` 等同层,建议放在 `pauseAllForWifi` 之后)新增。`store` / `download` / `downloadQueue` / `episodeMetaPath` / `patchEpisodeMeta` 均在闭包/顶部 import 可用。

```ts
/** 该剧是否正在批量下载(详情页/ShowCard 重复发起检查用)。 */
function isBatchRunning(siteId: string, videoId: string): boolean {
  return batchStates.has(showKeyOf(siteId, videoId))
}

/**
 * 批量下载 worker pool。
 * - 预创建 queued entry(新集),让 ShowCard 即时反馈"已选 N 集下载中"
 * - 集级 concurrency 并发(默认 3);段级仍走 downloadQueue(全局 2,3 集分摊)
 * - download({skipWifiCheck:true}) 复用现有 early-return / upsert(保留续下)/ catch
 * - 磁盘不足 → 停整批;单集其他失败 → 该集 partial,继续
 * - 返回各集 ok/reason;同时记入 batchStates 供 scope B / ShowCard 取消
 */
async function batchDownload(
  inputs: DownloadInput[],
  opts: { concurrency?: number; skipWifiCheck?: boolean; showKey: string },
): Promise<Array<{ key: string; ok: boolean; reason?: string }>> {
  const concurrency = Math.min(opts.concurrency ?? 3, inputs.length || 1)

  // ① 预创建 queued(仅对 store 里不存在的集)
  for (const input of inputs) {
    const existing = store.lookup(input.siteId, input.videoId, input.epKey)
    if (!existing) {
      store.upsert({
        key: input.epKey,
        siteId: input.siteId,
        videoId: input.videoId,
        videoName: input.videoName,
        epIndex: input.epIndex,
        epName: input.epName,
        playFlag: input.playFlag,
        playUrl: input.playUrl,
        pic: input.pic,
        type: 'm3u8', // 占位;download() 的 detectCacheType 会覆盖真实 type。queued 阶段 UI 只读 status
        status: 'queued',
        totalBytes: 0,
        cachedBytes: 0,
        startedAt: Date.now(),
        updatedAt: Date.now(),
        lastAccessedAt: Date.now(),
      })
    }
  }

  // ② controller
  const ctrl: BatchController = {
    cancelled: false,
    cancel: (reason: 'user' | 'wifi' = 'user') => {
      ctrl.cancelled = true
      for (const input of inputs) {
        const e = store.lookup(input.siteId, input.videoId, input.epKey)
        if (!e) continue
        if (e.status === 'downloading') {
          if (reason === 'user') {
            // 用户取消:中断当前集段下载 + 标 partial+user
            // reason='wifi' 时 downloading 交给 pauseAllForWifi 统一处理(避免 interruptReason 冲突),这里跳过
            downloadQueue.cancel(e.key)
            e.status = 'partial'
            e.interruptReason = 'user'
            const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
            patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'user' })
              .catch((err: any) => console.warn(`[batch] cancel 写盘失败 ${e.key}:`, err))
          }
        }
        else if (e.status === 'queued') {
          // 排队的没下任何东西,直接移除
          store.remove(e.siteId, e.videoId, e.key)
        }
        // completed / partial 不动
      }
    },
  }
  batchStates.set(opts.showKey, ctrl)

  // ③ worker pool
  const results: Array<{ key: string; ok: boolean; reason?: string }> = []
  let idx = 0
  async function worker() {
    while (!ctrl.cancelled && idx < inputs.length) {
      const input = inputs[idx++]
      // 已缓存集(之前单集下过 / 别处在下)→ 幂等跳过,不计失败(避免 toast「失败 N 集」误导)
      const existing = store.lookup(input.siteId, input.videoId, input.epKey)
      if (existing && (existing.status === 'downloading' || existing.status === 'completed')) {
        results.push({ key: input.epKey, ok: true, reason: '已在缓存中' })
        continue
      }
      const r = await download(input, { skipWifiCheck: opts.skipWifiCheck })
      results.push({ key: input.epKey, ok: r.ok, reason: r.ok ? undefined : r.reason })
      // 磁盘不足 → 停整批(后续集也会失败,无谓重试)
      if (!r.ok && r.reason && r.reason.includes('磁盘')) {
        ctrl.cancelled = true
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))

  batchStates.delete(opts.showKey)
  return results
}

/** ShowCard「取消下载」调。 */
function cancelBatch(siteId: string, videoId: string, reason: 'user' | 'wifi' = 'user'): void {
  const ctrl = batchStates.get(showKeyOf(siteId, videoId))
  ctrl?.cancel(reason)
}

/** scope B 触发时调:停所有批量(worker + queued)。downloading 交给 pauseAllForWifi 统一标 wifi。 */
function cancelAllBatches(reason: 'user' | 'wifi' = 'user'): void {
  for (const ctrl of batchStates.values()) {
    ctrl.cancel(reason)
  }
}
```

- [ ] **Step 3: 导出新增函数**

找到 `useVideoCache()` 的 return 对象(line 555-567),加入新函数(保留现有所有导出):

```ts
return {
  isSupported,
  download,
  cancel,
  removeOne,
  removeShow,
  resumeShow,
  pauseAllForWifi,
  clearAll,
  cleanupLegacyCache,
  entries,
  shows,
  batchDownload,      // 新增
  cancelBatch,        // 新增
  cancelAllBatches,   // 新增
  isBatchRunning,     // 新增
  ensureWifiConfirmed,// 新增(Task 2 已定义)
}
```

- [ ] **Step 4: 验证语法**

Run: `pnpm build:h5`
Expected: 构建成功

**说明**:此时 `batchDownload` 无调用方(后续 task 接入),build 通过即说明类型/语法正确。

---

### Task 4: `resumeShow` 改用 `batchDownload` + `ShowAgg.queuedEpisodes`

**Files:**
- Modify: `src/composables/useVideoCache.ts`(ShowAgg line 571-584 + shows computed line 525-553 + resumeShow line 471-492)

- [ ] **Step 1: `ShowAgg` 加 `queuedEpisodes` 字段**

找到 `ShowAgg` interface(line 571-584),加字段(放在 `partialEpisodes` 后):

```ts
export interface ShowAgg {
  siteId: string
  videoId: string
  videoName: string
  pic?: string
  totalEpisodes: number
  completedEpisodes: number
  downloadingEpisodes: number
  partialEpisodes: number
  queuedEpisodes: number   // 新增
  totalBytes: number
  lastAccessedAt: number
}
```

- [ ] **Step 2: `shows` computed 聚合 queued**

找到 `shows` computed(line 525-553)。在初始化字面量(line 531-542)加 `queuedEpisodes: 0`:

```ts
agg = {
  siteId: e.siteId,
  videoId: e.videoId,
  videoName: e.videoName,
  pic: e.pic,
  totalEpisodes: 0,
  completedEpisodes: 0,
  downloadingEpisodes: 0,
  partialEpisodes: 0,
  queuedEpisodes: 0,   // 新增
  totalBytes: 0,
  lastAccessedAt: 0,
}
```

在聚合 else-if 链(line 545-548)加 queued 分支:

```ts
agg.totalEpisodes++
if (e.status === 'completed') agg.completedEpisodes++
else if (e.status === 'downloading') agg.downloadingEpisodes++
else if (e.status === 'partial') agg.partialEpisodes++
else if (e.status === 'queued') agg.queuedEpisodes++   // 新增
agg.totalBytes += e.cachedBytes
```

- [ ] **Step 3: `resumeShow` 改用 `batchDownload`**

找到 `resumeShow`(line 471-492),整段替换为:

```ts
/**
 * 批量续下整剧所有 partial 状态 entries —— ShowCard「继续下载」按钮专用。
 * 改用 batchDownload(集级 3 并发),与详情页批量下载体验一致。
 * @returns 各 entry 的 ok/reason 数组(便于 UI 显示"已续下 N 集 / 失败 M 集")
 */
async function resumeShow(
  siteId: string,
  videoId: string,
): Promise<Array<{ key: string; ok: boolean; reason?: string }>> {
  const eps = store.lookupShow(siteId, videoId).filter(e => e.status === 'partial')
  console.log(`[cache-resume-show] ${siteId}::${videoId} 批量续下 ${eps.length} 集`)
  if (!eps.length) return []
  const inputs: DownloadInput[] = eps.map(ep => ({
    siteId: ep.siteId,
    videoId: ep.videoId,
    videoName: ep.videoName,
    epIndex: ep.epIndex,
    epName: ep.epName,
    epKey: ep.key,
    playFlag: ep.playFlag,
    playUrl: ep.playUrl,
    pic: ep.pic,
  }))
  // 续下不走 scope A(由 ShowCard 入口 ensureWifiConfirmed 兜一次);集级 3 并发
  return batchDownload(inputs, {
    concurrency: 3,
    skipWifiCheck: true,
    showKey: showKeyOf(siteId, videoId),
  })
}
```

- [ ] **Step 4: 验证语法**

Run: `pnpm build:h5`
Expected: 构建成功

---

### Task 5: reconcile 快路径清理 queued

**Files:**
- Modify: `src/App.vue::reconcileVideoCacheOnBoot` 快路径(line 225-246 的 `if (!exists)` 块)

- [ ] **Step 1: 快路径加 queued 清理分支**

找到 `reconcileVideoCacheOnBoot` 快路径循环(line 225 起)。**原 `if (!exists)` 块**(line 228-233):
```ts
if (!exists) {
  // 目录丢失:completed → corrupted(原逻辑保留)
  if (entry.status === 'completed') entry.status = 'corrupted'
  entry.lastAccessedAt = Date.now()
  continue
}
```

**改为**(在 completed 分支后加 queued 分支):
```ts
if (!exists) {
  // 目录丢失:completed → corrupted(原逻辑保留)
  if (entry.status === 'completed') entry.status = 'corrupted'
  // queued 无目录(没下任何东西,download 未 ensureDir)→ 移除强杀残留
  // 避免强杀后 queued entry 变僵尸(显示"排队中"但永远不动)
  else if (entry.status === 'queued') {
    console.log(`[cache-reconcile] 清理僵尸 queued entry: ${entry.key}`)
    store.remove(entry.siteId, entry.videoId, entry.key)
    continue
  }
  entry.lastAccessedAt = Date.now()
  continue
}
```

- [ ] **Step 2: 验证语法**

Run: `pnpm build:h5`
Expected: 构建成功

**说明**:慢路径(line 167-213 扫盘重建)天然清理 queued(无 `_meta.json` 扫不到 → 不进 newEntries),无需改动。reconcile 只在 onLaunch 跑,无 worker 在跑,不会误删正在接管的 queued。

---

### Task 6: scope B 回调加 `cancelAllBatches`

**Files:**
- Modify: `src/App.vue::onLaunch` 内 `uni.onNetworkStatusChange` 回调(scope B 触发块)

- [ ] **Step 1: scope B 触发块加 `cancelAllBatches('wifi')`**

找到 `src/App.vue` 的 `onLaunch` 内 `uni.onNetworkStatusChange` 回调(WiFi-only scope B,触发 `pauseAllForWifi` 的 if 块)。**原代码**(约 line 217-229):

```ts
if (
  prevNetworkType !== null
  && settingStore.wifiOnlyDownload
  && isNonMetered(prevNetworkType)
  && isMetered(curr)
) {
  // WiFi → 移动网络 切换 + 开关 ON:暂停所有下载
  // 静态 import → 同步调用,避免动态 import .then() 的异步窗口
  useVideoCache().pauseAllForWifi()
  uni.showToast({ title: '已切换到移动网络，下载已暂停', icon: 'none' })
}
```

**改为**(在 `pauseAllForWifi()` **之前**加 `cancelAllBatches('wifi')`):

```ts
if (
  prevNetworkType !== null
  && settingStore.wifiOnlyDownload
  && isNonMetered(prevNetworkType)
  && isMetered(curr)
) {
  // 先停所有批量(worker + queued),再 pauseAllForWifi 处理 downloading
  // 顺序重要:先 cancelAllBatches 停 worker,防 pauseAllForWifi cancel 后 worker 又取新集
  useVideoCache().cancelAllBatches('wifi')
  useVideoCache().pauseAllForWifi()
  uni.showToast({ title: '已切换到移动网络，下载已暂停', icon: 'none' })
}
```

⚠️ `useVideoCache` 在 App.vue 顶层是静态 import(WiFi-only spec line 241 确认),`useVideoCache().cancelAllBatches` 直接可调,与现有 `pauseAllForWifi` 调用方式一致。

- [ ] **Step 2: 验证语法**

Run: `pnpm build:h5`
Expected: 构建成功

---

### Task 7: CacheItem.vue queued 适配(二级页)

**Files:**
- Modify: `src/pages-sub/my-video-cache/components/CacheItem.vue`(statusMeta line 46-61 + 模板 line 179/190-199/214)

- [ ] **Step 1: `statusMeta` 加 queued 分支**

找到 `statusMeta` computed(line 46-61),在 `downloading` case 后加 `queued`:

```ts
const statusMeta = computed(() => {
  switch (props.entry.status) {
    case 'completed':
      return { label: '已缓存', tone: 'ok' }
    case 'downloading':
      return { label: '下载中', tone: 'busy' }
    case 'queued':
      return { label: '排队中', tone: 'busy' }   // 新增
    case 'partial':
      return { label: '不完整', tone: 'warn' }
    case 'corrupted':
      return { label: '已损坏', tone: 'err' }
    case 'failed':
      return { label: '失败', tone: 'err' }
    default:
      return { label: '未知', tone: 'idle' }
  }
})
```

- [ ] **Step 2: status-pulse 对 queued 显示**

找到 status-pulse(line 179):
```html
<view v-if="entry.status === 'downloading'" class="status-pulse" />
```
改为:
```html
<view v-if="entry.status === 'downloading' || entry.status === 'queued'" class="status-pulse" />
```

- [ ] **Step 3: wd-tag 链加 queued**

找到 meta 区的 wd-tag 链(line 190-199),在 partial tag 后加 queued tag:

```html
<wd-tag v-if="entry.status === 'completed'" type="success" plain custom-class="meta-tag">已缓存</wd-tag>
<wd-tag v-else-if="entry.status === 'partial'" type="warning" plain custom-class="meta-tag">不完整</wd-tag>
<wd-tag v-else-if="entry.status === 'queued'" type="primary" plain custom-class="meta-tag">排队中</wd-tag>
<wd-tag
  v-else-if="entry.status === 'corrupted' || entry.status === 'failed'"
  type="danger"
  plain
  custom-class="meta-tag"
>
  {{ statusMeta.label }}
</wd-tag>
```

- [ ] **Step 4: foot 操作区对 queued 只读**

找到 foot 操作行(line 214):
```html
<view class="foot">
```
改为(加 `v-if`,queued 时隐藏整个 foot):
```html
<view v-if="entry.status !== 'queued'" class="foot">
```

queued 集是批量任务的一部分,二级页操作(`removeOne` 删 entry)会让 worker 取到时 lookup undefined → 新建重下(竞态)。故 queued 集隐藏 foot(删除/继续/暂停/播放),只显示信息 + "排队中" tag。集变 completed/partial 后 foot 自动恢复。

- [ ] **Step 5: 验证语法 + 手动验证**

Run: `pnpm build:h5`
Expected: 构建成功

手动验证(真机):批量下载中进二级页 → queued 集显示"排队中" tag + 脉动点、无操作按钮;下载完成或取消后集变 completed/partial,操作按钮恢复。

---

### Task 8: ShowCard.vue statusMeta queued + 取消/继续按钮

**Files:**
- Modify: `src/pages-sub/my-video-cache/components/ShowCard.vue`(statusMeta line 57-63 + 解构 line 18 + 模板 actions line 143-147 + 样式)

- [ ] **Step 1: `statusMeta` 处理 queued**

找到 `statusMeta` computed(line 57-63),在 downloading 后加 queued:

```ts
const statusMeta = computed(() => {
  const s = props.show
  if (s.downloadingEpisodes > 0) return { label: `${s.downloadingEpisodes} 集下载中`, tone: 'busy' }
  if (s.queuedEpisodes > 0) return { label: `${s.queuedEpisodes} 集排队中`, tone: 'busy' }   // 新增
  if (s.completedEpisodes === s.totalEpisodes) return { label: '全部已缓存', tone: 'ok' }
  if (s.partialEpisodes > 0) return { label: `${s.partialEpisodes} 集未完成`, tone: 'warn' }
  return { label: '部分已缓存', tone: 'idle' }
})
```

- [ ] **Step 2: 解构 + 按钮逻辑**

找到现有解构(line 18):
```ts
const { removeShow } = useVideoCache()
```
改为一次性解构,并加按钮 computed/handler(放在 `onRemove` 函数附近):

```ts
const { removeShow, cancelBatch, resumeShow, isBatchRunning, ensureWifiConfirmed } = useVideoCache()

const hasActiveBatch = computed(() =>
  props.show.downloadingEpisodes > 0 || props.show.queuedEpisodes > 0,
)
const hasPartialOnly = computed(() =>
  !hasActiveBatch.value && props.show.partialEpisodes > 0,
)

async function onCancelBatch() {
  cancelBatch(props.show.siteId, props.show.videoId, 'user')
  uni.showToast({ title: '已取消下载', icon: 'none' })
}

async function onResumeShow() {
  if (isBatchRunning(props.show.siteId, props.show.videoId)) {
    uni.showToast({ title: '该剧正在批量下载', icon: 'none' })
    return
  }
  if (!await ensureWifiConfirmed()) return
  const results = await resumeShow(props.show.siteId, props.show.videoId)
  const ok = results.filter(r => r.ok).length
  uni.showToast({ title: ok ? `已续下 ${ok} 集` : '没有需要续下的集', icon: 'none' })
}
```

- [ ] **Step 3: 模板 actions 区加按钮**

找到 `.actions` 区(line 143-147):
```html
<view class="actions">
  <view class="btn-del" hover-class="btn-del-hover" :hover-stay-time="80" @tap.stop="onRemove">
    <view class="icon-del" />
  </view>
</view>
```
改为(在 `btn-del` 前加取消/继续按钮):

```html
<view class="actions">
  <view v-if="hasActiveBatch" class="btn-action btn-cancel" @tap.stop="onCancelBatch">
    <wd-icon name="close-circle" size="20px" color="#ef4444" />
  </view>
  <view v-else-if="hasPartialOnly" class="btn-action btn-resume" @tap.stop="onResumeShow">
    <wd-icon name="download" size="20px" color="var(--zy-accent)" />
  </view>
  <view class="btn-del" hover-class="btn-del-hover" :hover-stay-time="80" @tap.stop="onRemove">
    <view class="icon-del" />
  </view>
</view>
```

- [ ] **Step 4: 加按钮样式**

在 `<style>` 内 `.actions` 区附近(line 267-273 之后)加:

```scss
.btn-action {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  background: var(--zy-bg-card-hover);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 200ms ease;
}
```

- [ ] **Step 5: 验证语法 + 手动验证**

Run: `pnpm build:h5`
Expected: 构建成功

手动验证(真机):批量下载中,ShowCard 显示「取消下载」(红 ×);该剧有 partial 无下载时显示「继续下载」;点取消 → downloading 降 partial、queued 消失、completed 保留。

---

### Task 9: detail/index.vue 批量入口 + 多选模式

**Files:**
- Modify: `src/pages-sub/detail/index.vue`(script + 模板 eps 区 line 329-354 + 样式)

- [ ] **Step 1: script 加批量状态 + 函数**

在 `<script setup>` 内(约 line 28 `scrollIntoEp` 附近)加批量状态:

```ts
const batchMode = ref(false)
const selectedEps = ref<Set<number>>(new Set())   // ep.index 集合

function enterBatch() {
  batchMode.value = true
  selectedEps.value = new Set(episodes.value.map(e => e.index))   // 默认全选
}
function toggleEp(index: number) {
  // 重新赋值新 Set 触发 ref 更新(避免 ref<Set> mutation 响应式边界争议)
  const next = new Set(selectedEps.value)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  selectedEps.value = next
}
function selectAll() {
  selectedEps.value = new Set(episodes.value.map(e => e.index))
}
function exitBatch() {
  batchMode.value = false
  selectedEps.value.clear()
}

const selectedCount = computed(() => selectedEps.value.size)
```

- [ ] **Step 1b: 批量模式切线路重新全选(避免 selectedEps 错位)**

`selectedEps` 存的是 `ep.index`。切换线路(`activeFlagIndex`)后 `episodes` computed 重算为新线路的集,旧 index 会指向不同集 → 勾选/取消状态错位(用户以为取消的是 A 线路第 3 集,实际被取消的是 B 线路第 3 集)。修改现有 `watch(activeFlagIndex)`(line 84-89),批量模式下切线路时重新全选新线路:

找到现有 watch(line 84-89):
```ts
watch(activeFlagIndex, () => {
  scrollIntoEp.value = ''
  if (historyEpIndex.value >= 0) {
    nextTick(() => { scrollIntoEp.value = `ep-${historyEpIndex.value}` })
  }
})
```
改为:
```ts
watch(activeFlagIndex, () => {
  if (batchMode.value) {
    // 批量模式切线路:selectedEps 重新全选新线路(否则旧 index 错位指向不同集)
    selectedEps.value = new Set(episodes.value.map(e => e.index))
    return
  }
  scrollIntoEp.value = ''
  if (historyEpIndex.value >= 0) {
    nextTick(() => { scrollIntoEp.value = `ep-${historyEpIndex.value}` })
  }
})
```

- [ ] **Step 2: `onDownloadSelected` 函数**

在 `onCacheEpisode`(line 188-207)之后加:

```ts
async function onDownloadSelected() {
  if (!detail.value) return
  const selected = episodes.value.filter(e => selectedEps.value.has(e.index))
  if (!selected.length) return

  // 重复发起检查
  if (cache.isBatchRunning(siteStore.currentSiteId || '', detail.value.id)) {
    uni.showToast({ title: '该剧正在批量下载', icon: 'none' })
    return
  }
  // scope A 一次确认
  if (!await cache.ensureWifiConfirmed()) return
  // 数量软阈值提示
  if (selected.length > 20) {
    const { confirm } = await uni.showModal({
      title: '批量下载',
      content: `已选 ${selected.length} 集,预计占用较多存储空间,确认下载?`,
      confirmText: '继续',
      cancelText: '取消',
    })
    if (!confirm) return
  }

  const flag = detail.value.playFlags[activeFlagIndex.value] || ''
  const inputs = selected.map(ep => ({
    siteId: siteStore.currentSiteId || '',
    videoId: detail.value!.id,
    videoName: detail.value!.name || '',
    epIndex: ep.index,
    epName: ep.name || `第${ep.index + 1}集`,
    epKey: deriveEpisodeKey({ epIndex: ep.index, playFlag: flag }),
    playFlag: flag,
    playUrl: ep.url,
    pic: detail.value!.pic,
  }))

  exitBatch()   // 退出多选模式,下载后台跑(useVideoCache 单例不随页面销毁)

  const results = await cache.batchDownload(inputs, {
    concurrency: 3,
    skipWifiCheck: true,
    showKey: `${siteStore.currentSiteId || ''}::${detail.value.id}`,
  })
  const ok = results.filter(r => r.ok).length
  const fail = results.length - ok
  uni.showToast({
    title: fail ? `已下载 ${ok} 集,失败 ${fail} 集` : `已加入下载 ${ok} 集`,
    icon: 'none',
  })
}
```

- [ ] **Step 3: `cacheIconFor` 加 queued 分支**

找到 `cacheIconFor`(line 173-179):
```ts
function cacheIconFor(ep: { index: number }): string {
  const e = cacheEntryOf(ep)
  if (!e) return 'download'
  if (e.status === 'downloading') return 'refresh'
  if (e.status === 'completed') return 'check'
  return 'download'
}
```
改为(queued 也显示旋转):
```ts
function cacheIconFor(ep: { index: number }): string {
  const e = cacheEntryOf(ep)
  if (!e) return 'download'
  if (e.status === 'downloading' || e.status === 'queued') return 'refresh'
  if (e.status === 'completed') return 'check'
  return 'download'
}
```

- [ ] **Step 4: 模板 eps-header 加「批量下载」按钮**

找到 eps-header(line 331-334):
```html
<view class="eps-header">
  <text class="eps-title">选集</text>
  <text class="eps-count">{{ episodes.length }} 集</text>
</view>
```
改为:
```html
<view class="eps-header">
  <text class="eps-title">选集</text>
  <view class="eps-header-right">
    <text v-if="!batchMode" class="eps-batch-btn" @tap="enterBatch">批量下载</text>
    <text v-else class="eps-count">已选 {{ selectedCount }} 集</text>
  </view>
  <text v-if="!batchMode" class="eps-count">{{ episodes.length }} 集</text>
</view>
```

- [ ] **Step 5: 模板 ep 卡片多选态**

找到 ep 卡片循环(line 337-351):
```html
<view
  v-for="ep in episodes"
  :key="ep.index"
  :id="`ep-${ep.index}`"
  class="ep"
  :class="{ history: ep.index === historyEpIndex }"
  @tap="goPlay(ep.index)"
>
  <text class="ep-name">{{ ep.name || `第${ep.index + 1}集` }}</text>
  <!-- #ifdef APP-PLUS -->
  <view class="ep-cache" @tap.stop="onCacheEpisode(ep)">
    <wd-icon :name="cacheIconFor(ep)" size="16px" :color="cacheColorFor(ep)" />
  </view>
  <!-- #endif -->
</view>
```
改为:
```html
<view
  v-for="ep in episodes"
  :key="ep.index"
  :id="`ep-${ep.index}`"
  class="ep"
  :class="{
    history: !batchMode && ep.index === historyEpIndex,
    selected: batchMode && selectedEps.has(ep.index),
  }"
  @tap="batchMode ? toggleEp(ep.index) : goPlay(ep.index)"
>
  <text class="ep-name">{{ ep.name || `第${ep.index + 1}集` }}</text>
  <!-- 选中勾(仅批量模式) -->
  <view v-if="batchMode" class="ep-check" :class="{ checked: selectedEps.has(ep.index) }">
    <wd-icon v-if="selectedEps.has(ep.index)" name="check" size="14px" color="#fff" />
  </view>
  <!-- 单集缓存图标(仅非批量模式) -->
  <!-- #ifdef APP-PLUS -->
  <view v-if="!batchMode" class="ep-cache" @tap.stop="onCacheEpisode(ep)">
    <wd-icon :name="cacheIconFor(ep)" size="16px" :color="cacheColorFor(ep)" />
  </view>
  <!-- #endif -->
</view>
```

- [ ] **Step 6: 模板加底部操作栏**

在 detail-page 根 `<view>` 内、`</template>` 前(eps 区之后)加底部操作栏(批量模式时 fixed 显示):

```html
<!-- 批量下载操作栏 -->
<view v-if="batchMode" class="batch-bar">
  <view class="batch-bar-btn" @tap="selectAll">全选</view>
  <view class="batch-bar-spacer" />
  <view
    class="batch-bar-primary"
    :class="{ disabled: !selectedCount }"
    @tap="onDownloadSelected"
  >
    下载已选 {{ selectedCount }} 集
  </view>
  <view class="batch-bar-btn" @tap="exitBatch">取消</view>
</view>
```

- [ ] **Step 7: 加样式**

在 `<style>` 内(eps 相关样式之后,约 line 690 `.ep-cache` 块附近)加:

```scss
.eps-header-right {
  margin-left: auto;
  display: flex;
  align-items: center;
}
.eps-batch-btn {
  font-size: 24rpx;
  color: var(--zy-accent);
  padding: 6rpx 16rpx;
  border: 1rpx solid color-mix(in srgb, var(--zy-accent) 40%, transparent);
  border-radius: 24rpx;
}

/* ep 选中态 */
.ep.selected {
  border-color: var(--zy-accent);
  background: color-mix(in srgb, var(--zy-accent) 12%, transparent);
}
.ep-check {
  position: absolute;
  top: 4rpx;
  right: 4rpx;
  width: 32rpx;
  height: 32rpx;
  border-radius: 50%;
  border: 2rpx solid var(--zy-border);
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg);
}
.ep-check.checked {
  background: var(--zy-accent);
  border-color: var(--zy-accent);
}

/* 批量操作栏 */
.batch-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 16rpx 32rpx calc(env(safe-area-inset-bottom) + 16rpx);
  background: var(--zy-bg-card);
  border-top: 1rpx solid var(--zy-border);
  display: flex;
  align-items: center;
  gap: 16rpx;
  z-index: 50;
}
.batch-bar-btn {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  padding: 12rpx 8rpx;
}
.batch-bar-spacer {
  flex: 1;
}
.batch-bar-primary {
  flex-shrink: 0;
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-bg);
  background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
  padding: 18rpx 36rpx;
  border-radius: 999rpx;
}
.batch-bar-primary.disabled {
  opacity: 0.4;
}
```

- [ ] **Step 8: 验证语法 + 全流程手动验证**

Run: `pnpm build:h5`
Expected: 构建成功

手动验证(真机,完整流程):
- 详情页点「批量下载」→ 多选模式,默认全选,ep 卡片右上角选中勾,单集缓存图标隐藏
- 取消勾选若干集 → 「下载已选 N 集」计数更新;清空选择按钮变 disabled
- 点「下载已选」→ 退出多选,toast「已加入下载 N 集」
- WiFi 下批量下载(开关 ON)→ 不弹窗
- 4G 下批量下载(开关 ON)→ 弹窗**一次**(不是 N 次),确认=继续,取消=中止
- 批量下 10 集 → 缓存页 ShowCard 显示「10 集下载中」;进二级页 queued 集显示「排队中」无操作按钮
- 批量下 25 集 → 弹「占用较多空间」确认窗
- ShowCard 点「取消下载」→ downloading 降 partial、queued 消失、completed 保留
- 同剧批量中再次在详情页/ShowCard 触发 → toast「该剧正在批量下载」
- 批量中 WiFi→4G 切换(开关 ON)→ 批量停 + toast
- 强杀 APP 重启 → queued entry 被清理(reconcile 快路径),无僵尸「排队中」
- 集级并发回归:批量下 6 集,观察同时最多 3 集 downloading(段级共享 downloadQueue 2 并发)

---

## Self-Review

**1. Spec coverage**(spec 章节 → task):
- §1 CacheStatus queued → T1 ✓
- §2.1 ensureWifiConfirmed → T2 ✓
- §2.2 download skipWifiCheck → T2 ✓
- §2.3 batchDownload + controller + 模块级 batchStates → T3 ✓
- §2.4 resumeShow 改造 → T4 ✓
- §2.5 cancelBatch / cancelAllBatches → T3 ✓
- §2.6 ShowAgg.queuedEpisodes + shows 聚合 → T4 ✓
- §2.7 导出 → T3 ✓
- §3 detail 批量入口 + 多选 → T9 ✓
- §4 ShowCard statusMeta + 按钮 → T8 ✓
- §5 App.vue scope B cancelAllBatches → T6 ✓
- §6 reconcile 快路径 queued 清理 → T5 ✓
- §7 CacheItem queued 适配 → T7 ✓

**2. Placeholder scan**:无 TBD/TODO,每个 step 含完整代码或精确命令。✓

**3. Type consistency**:`batchDownload` / `cancelBatch` / `cancelAllBatches` / `isBatchRunning` / `ensureWifiConfirmed` / `showKeyOf` / `queuedEpisodes` / `BatchController` 跨 task 命名一致;`DownloadInput` / `episodeMetaPath` / `patchEpisodeMeta` / `deriveEpisodeKey` 均为现有符号。✓

**4. 行号说明**:plan 行号基于当前代码(spec 探索时确认)。实际编辑可能因前序 task 改动行号偏移,worker 按"找到 X 函数/块 + 原代码片段"定位,不以行号为唯一依据。

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-07-28-batch-download.md`.

**用户偏好提醒**:无论哪种执行方式,遵循「不 commit,全部 task 完成后统一提交 + 中文 commit message」。建议统一 commit message:

```
feat(video-cache): 多集批量下载（集级3并发 + 排队 + 取消 + WiFi协同）

- 详情页「批量下载」多选入口（默认全选 + 底部操作栏）
- ShowCard「继续下载」补全 partial（复用 resumeShow，改集级3并发）
- batchDownload worker pool + 模块级 per-show controller
- 预创建 queued entry + ShowAgg.queuedEpisodes 区分下载中/排队
- ShowCard「取消下载」+ scope B cancelAllBatches WiFi 协同
- CacheItem/reconcile 适配 queued 状态
```

**两种执行选项:**

**1. Subagent-Driven(推荐)** — 每个 task 派发独立 subagent,task 间 review,迭代快。REQUIRED SUB-SKILL: superpowers:subagent-driven-development

**2. Inline Execution** — 当前会话内按 task 执行,检查点 review。REQUIRED SUB-SKILL: superpowers:executing-plans

**鉴于你「文档先行,代码自己写」的偏好**,你也可以直接拿这份 plan 自己实现 —— plan 已含每个 task 的完整代码 + 验证步骤,可独立执行。

**选哪种?**
