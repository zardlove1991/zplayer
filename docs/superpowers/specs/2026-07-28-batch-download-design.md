# 视频缓存多集批量下载

**日期**:2026-07-28
**状态**:设计已确认,待写实施计划
**backlog**:`docs/backlog.md` §3
**复杂度**:~242 行
**依赖**:WiFi-only 下载(`docs/superpowers/specs/2026-07-28-wifi-only-download-design.md`)的 scope A 弹窗与 `skipWifiCheck` 协同方案(spec line 331 已预留)

## 背景

视频缓存已支持单集下载(详情页 ep 卡片右上角小图标 `onCacheEpisode` / 缓存页二级页 CacheItem)。痛点:一部剧几十集,逐集点"下载"麻烦。

需要批量下载:一次选多集(或整剧)下载,集级并发限流,支持排队与取消。

WiFi-only spec 已为批量场景预留协同方案:**批量入口一次确认 + `download` 加 `skipWifiCheck` 参数**(spec line 331)。本设计落地该方案。

## 目标

- 详情页「选集」区可批量下载:多选(默认全选)+ 集级 3 并发 + 排队
- 缓存页 ShowCard 可一键「继续下载」补全该剧 partial 集(复用现有 `resumeShow`,改并发模型)
- 排队中的集在 ShowCard 即时可见(预创建 `queued` entry,区分「下载中 X / 排队 Y」)
- 批量下载中途可在 ShowCard「取消下载」(保留 completed、停 downloading、清 queued)
- 与 WiFi-only 协同:批量入口一次 scope A 确认;scope B(切移动网络)停所有批量

## 非目标

- 不做清晰度选择(默认最高 BANDWIDTH,沿用 `fetchMediaPlaylist` line 746-748)
- 不做"选集下载"以外的多选场景(批量删除仍走现有 `removeShow`)
- 不做跨剧批量(一次只批量下一部剧的当前线路)
- 不持久化批量任务(强杀 APP 后 queued 由 reconcile 清理,用户重新发起)
- 不做集级并发数可配置(写死 3)
- H5 端不显示批量入口(缓存本身 H5 不支持,`isSupported()` 已拦截)

## 决策汇总

| # | 决策点 | 选定 | 理由 |
|---|---|---|---|
| 1 | 入口范围 | 详情页「批量下载」+ 缓存页 ShowCard「继续下载」 | 场景甲(下整剧)是核心痛点;场景乙(`resumeShow`)基础设施已就绪,边际成本低 |
| 2 | 并发模型 | 集级 3 并发 worker pool;段级 `downloadQueue` 保持 2 | 3 集一批完成节奏平衡;段级 2 是 CDN 友好稳定值,提到 6 连接恐触发限流;总耗时不变(段总量决定) |
| 3 | 选集交互 | 单一「批量下载」入口 → 多选模式默认全选 → 底部操作栏确认 | 一个入口覆盖"全部下载"(全选直接确认)和"选集下载"(取消部分) |
| 4 | 数量限制 | 软阈值 20 弹窗提示 + 磁盘 `checkDiskBeforeDownload` 兜底;不设硬上限 | 20 覆盖大多数单季(动漫 12-24 / 电视剧 20-40);硬上限妨碍长篇(海贼王 52+);磁盘不足由现有逻辑兜底 |
| 5 | 取消语义 | ShowCard「取消下载」:保留 completed、downloading→partial+user、queued 移除 | 集级并发下"取消但保留已完成"是刚需 |
| 6 | WiFi 协同(scope A) | 批量入口一次确认 + `download({skipWifiCheck:true})` | 直接套 WiFi-only spec line 331 预留方案;避免逐集弹 N 次窗 |
| 7 | WiFi 协同(scope B) | scope B 触发 `cancelAllBatches('wifi')` + 现有 `pauseAllForWifi` | 否则 worker 会继续从 queued 取集在移动网络下下载,违背 WiFi-only 意图 |
| 8 | 排队反馈 | 预创建 `queued` entry + `ShowAgg.queuedEpisodes` 区分下载中/排队 | 集级并发下"3 下载 + 7 排队"是核心信息,用户需见全貌;渐进式会困惑 |
| 9 | 重复发起 | 同剧已有批量在跑 → 拒绝 + toast | YAGNI 合并;首版简单拒绝 |
| 10 | `download` 改造 | 只加 `skipWifiCheck?: boolean` 参数,不抽 `downloadCore` | 复用现有 early-return / upsert(保留续下字段)/ catch,改动最小;`queued` 不命中 early-return(只跳 downloading/completed)自然被接管 |

## 架构

### 模块改动一览

| 文件 | 改动 | 职责 |
|---|---|---|
| `composables/useVideoCache.ts` | 新增 `batchDownload` / `cancelBatch` / `cancelAllBatches` / `isBatchRunning` / `ensureWifiConfirmed`;`download` 加 `skipWifiCheck`;`resumeShow` 改用 `batchDownload`;`ShowAgg` 加 `queuedEpisodes` | 批量入口的 worker pool、预创建 queued、per-show 取消 controller、scope A 复用 |
| `stores/video-cache.ts` | `CacheStatus` 加 `'queued'` | 新状态(persist 自动兼容,见下) |
| `pages-sub/detail/index.vue` | 「选集」区加「批量下载」入口 + 多选模式 + 底部操作栏;`cacheIconFor`/`cacheColorFor` 加 queued 分支 | 场景甲入口 |
| `pages-sub/my-video-cache/components/ShowCard.vue` | `statusMeta` 处理 queued;加「取消下载」/「继续下载」按钮 | 场景乙入口 + 取消入口 |
| `App.vue` | scope B 监听回调里追加 `cancelAllBatches('wifi')` | WiFi 协同:停批量 |
| `App.vue::reconcileVideoCacheOnBoot` 快路径 | queued entry 无目录 → `store.remove` | 清理强杀残留 |

### 数据流

**场景甲:详情页批量下载**
```
点「批量下载」→ 进入多选模式(默认全选,ep 卡片显示 checkbox)
→ 调整选择 → 点「下载已选 N 集」
→ [scope A 一次] ensureWifiConfirmed()(开关 ON + 移动网络 → 弹窗;取消则中止)
→ [重复检查] isBatchRunning(showKey) → toast「该剧正在批量下载」并中止
→ [数量] N > 20 → uni.showModal 提示占用(取消则中止)
→ exitBatch()(退出多选模式,不阻塞下载)
→ batchDownload(inputs, { concurrency:3, skipWifiCheck:true, showKey })
   ① 预创建:遍历 inputs,store 里不存在的集 → upsert(status:'queued', cachedBytes:0)
      partial/downloading/completed 不动(后者会被 worker 跳过)
   ② 注册 controller 到 batchStates(供取消)
   ③ worker pool(3 个 worker):
      while (!cancelled && idx < inputs.length):
        input = inputs[idx++]
        await download(input, { skipWifiCheck:true })
          - download 内部:queued 不命中 early-return → upsert 为 downloading(保留 cachedBytes)
            → detectCacheType → downloadM3U8/downloadHtml → 段走 downloadQueue(全局 2 并发)
        失败 reason 含「磁盘」→ ctrl.cancelled=true(停整批,后续也会失败)
        单集其他失败 → 该集 partial,继续下一集
   ④ batchStates.delete(showKey)
   ⑤ 返回 results
→ toast「已下载 X 集 / 失败 Y 集」
```

**场景乙:ShowCard「继续下载」**(`resumeShow` 改造)
```
点「继续下载」(该剧有 partial 集,无 downloading/queued)
→ [scope A 一次] ensureWifiConfirmed()
→ [重复检查] isBatchRunning
→ resumeShow(siteId, videoId)
   内部:lookupShow filter partial → 映射 inputs → batchDownload(inputs, {concurrency:3, skipWifiCheck:true, showKey})
   (partial entry 已存在,不预创建 queued;worker 直接 download 续下,复用现有续下逻辑)
```

**取消**(ShowCard「取消下载」)
```
点「取消下载」(该剧有 downloading/queued)
→ cancelBatch(siteId, videoId, 'user')
   ① ctrl.cancelled = true(worker 完成当前集后不再取新集)
   ② 遍历 inputs:
      - downloading → downloadQueue.cancel(epKey) 中断段下载 + status='partial' + interruptReason='user' + 写 _meta.json
      - queued → store.remove(没下任何东西)
      - completed/partial → 不动
   ③ worker 当前 await 的 download() 因 queue.cancel throw → catch(interruptReason 已是 'user',守卫保留)→ 循环见 cancelled 退出
```

**scope B(WiFi→移动网络切换)**
```
App.vue onNetworkStatusChange 回调(现有)
→ isNonMetered(prev) && isMetered(curr) && 开关 ON:
   ① cancelAllBatches('wifi')   // 新增:停所有批量 worker + 清 queued(downloading 不碰,交给②)
   ② pauseAllForWifi()           // 现有:所有 downloading → partial+wifi
   ③ toast(现有)
```

## 详细设计

### 1. `stores/video-cache.ts`:`CacheStatus` 加 `'queued'`

```ts
export type CacheStatus =
  | 'downloading'
  | 'completed'
  | 'partial'
  | 'corrupted'
  | 'failed'
  | 'queued'   // 新增:批量下载已选中但未开始(worker 未取到)
```

**persist 兼容**:`pinia-plugin-persistedstate` 序列化整个 `entries`,新状态 `'queued'` 只是 string 字面量,老持久化数据无此值不影响(老 entry 不会是 queued)。`CachedEpisode` interface 字段不变,无需迁移。

### 2. `composables/useVideoCache.ts`:核心改造

#### 2.1 抽 `ensureWifiConfirmed()` helper(scope A 复用)

抽出 `download()` 现有 scope A 弹窗逻辑(line 83-103),供批量入口复用:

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

#### 2.2 `download()` 加 `skipWifiCheck` 参数,scope A 改用 helper

```ts
async function download(
  input: DownloadInput,
  opts?: { skipWifiCheck?: boolean },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isSupported()) return { ok: false, reason: '当前平台不支持视频缓存' }

  // === scope A: WiFi-only 流量保护(批量场景 skipWifiCheck:true 跳过,由入口 ensureWifiConfirmed 兜一次) ===
  if (!opts?.skipWifiCheck) {
    if (!await ensureWifiConfirmed()) {
      return { ok: false, reason: '用户已取消' }
    }
  }
  // 防御性 resume(scope B 用 cancel 不清 queue.paused,但 pause 粘性会让 tick 不拉 job → 卡死)
  downloadQueue.resume()

  // 磁盘严重不足时直接拒绝
  const diskBlock = await store.checkDiskBeforeDownload()
  if (diskBlock) return { ok: false, reason: diskBlock }

  const existing = store.lookup(input.siteId, input.videoId, input.epKey)
  // 注意:只跳过 downloading/completed;queued 不命中 → 批量预创建的 queued 会被正常接管
  if (existing && (existing.status === 'downloading' || existing.status === 'completed')) {
    return { ok: false, reason: '已在缓存中' }
  }

  // ... 其余 detectCacheType / upsert / downloadM3U8/downloadHtml / catch 不变
  // upsert 时 existing?.cachedBytes ?? 0 保留续下字段:queued(cachedBytes=0)→ downloading(0);
  // partial(cachedBytes>0)→ downloading(保留>0,复用现有续下)
}
```

**关键不变量**:`download()` 主体(line 122-197 的 detectCacheType / upsert / 下载 / catch)**零改动**。`upsert` 的 `existing?.cachedBytes ?? 0` 已正确处理 queued(0)和 partial(>0)两种 existing 态。

#### 2.3 新增 `batchDownload()` worker pool + per-show controller

```ts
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
              .catch(err => console.warn(`[batch] cancel 写盘失败 ${e.key}:`, err))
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
```

#### 2.4 `resumeShow` 改用 `batchDownload`

```ts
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

**与现有 `resumeShow` 差异**:原实现 `Promise.all(eps.map(download))` 是多集全并发(段级共享 2 槽);改用 `batchDownload` 后是集级 3 并发限流,与场景甲一致。

#### 2.5 取消 API + scope B 协同

```ts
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

#### 2.6 `ShowAgg` 加 `queuedEpisodes`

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

`shows` computed 聚合(line 545-548 的 else-if 链)加 queued 分支:

```ts
agg.totalEpisodes++
if (e.status === 'completed') agg.completedEpisodes++
else if (e.status === 'downloading') agg.downloadingEpisodes++
else if (e.status === 'partial') agg.partialEpisodes++
else if (e.status === 'queued') agg.queuedEpisodes++   // 新增
agg.totalBytes += e.cachedBytes
```

初始化对象(line 531-542)加 `queuedEpisodes: 0`。

#### 2.7 导出新增

```ts
return {
  // 现有...
  download,           // 签名加 opts 参数
  resumeShow,         // 内部改用 batchDownload
  batchDownload,      // 新增
  cancelBatch,        // 新增
  cancelAllBatches,   // 新增
  isBatchRunning,     // 新增
  ensureWifiConfirmed,// 新增
  pauseAllForWifi,    // 现有(scope B 用)
  // ...
}
```

### 3. `pages-sub/detail/index.vue`:批量入口 + 多选模式

#### 3.1 script 增量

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

async function onDownloadSelected() {
  if (!detail.value) return
  const selected = episodes.value.filter(e => selectedEps.value.has(e.index))
  if (!selected.length) return

  const showKey = `${siteStore.currentSiteId || ''}::${detail.value.id}`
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
    showKey,
  })
  const ok = results.filter(r => r.ok).length
  const fail = results.length - ok
  uni.showToast({
    title: fail ? `已下载 ${ok} 集,失败 ${fail} 集` : `已加入下载 ${ok} 集`,
    icon: 'none',
  })
}
```

`cacheIconFor` / `cacheColorFor` 加 queued 分支(批量发起后用户仍停留在详情页的反馈):

```ts
function cacheIconFor(ep: { index: number }): string {
  const e = cacheEntryOf(ep)
  if (!e) return 'download'
  if (e.status === 'downloading' || e.status === 'queued') return 'refresh'   // queued 也显示旋转
  if (e.status === 'completed') return 'check'
  return 'download'
}
```

#### 3.2 模板增量

「选集」标题区(line 331-334)加「批量下载」按钮:

```html
<view class="eps-header">
  <text class="eps-title">选集</text>
  <view class="eps-header-right">
    <text v-if="!batchMode" class="eps-batch-btn" @tap="enterBatch">批量下载</text>
    <text v-else class="eps-count">已选 {{ selectedCount }} 集</text>
  </view>
  <text class="eps-count" v-if="!batchMode">{{ episodes.length }} 集</text>
</view>
```

ep 卡片(line 337-351):`batchMode` 时整体 `@tap` 改为 `toggleEp`,右上角单集缓存图标隐藏,左上角显示选中态:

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

底部操作栏(批量模式时 fixed 显示):

```html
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

### 4. `pages-sub/my-video-cache/components/ShowCard.vue`:状态 + 按钮

#### 4.1 `statusMeta` 处理 queued

```ts
const statusMeta = computed(() => {
  const s = props.show
  if (s.downloadingEpisodes > 0) return { label: `${s.downloadingEpisodes} 集下载中`, tone: 'busy' }
  if (s.queuedEpisodes > 0) return { label: `${s.queuedEpisodes} 集排队中`, tone: 'busy' }
  if (s.completedEpisodes === s.totalEpisodes) return { label: '全部已缓存', tone: 'ok' }
  if (s.partialEpisodes > 0) return { label: `${s.partialEpisodes} 集未完成`, tone: 'warn' }
  return { label: '部分已缓存', tone: 'idle' }
})
```

`progressPct` 不变(`completedEpisodes / totalEpisodes`,queued 拉低进度条合理——排队也算未完成)。

#### 4.2 按钮

```ts
// 合并现有 const { removeShow } = useVideoCache()(ShowCard line 18),一次性解构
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

模板 `.actions` 区(line 143-147)扩成纵向两按钮(删除整剧保留):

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

### 5. `App.vue`:scope B 协同

现有 scope B 回调(line 214-236 的 `onNetworkStatusChange`)在触发 pause 分支里追加一行:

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

**为什么先 cancelAllBatches 再 pauseAllForWifi**:`cancelAllBatches('wifi')` 只设 `ctrl.cancelled=true` + 清 queued(downloading 不碰,交给 pauseAllForWifi 统一标 wifi,避免 interruptReason 冲突)。若先 pauseAllForWifi(downloading→partial+wifi),worker 仍可能从 queued 取新集在移动网络下下载——cancelAllBatches 的 `cancelled=true` 才让 worker 停止取新集。

### 6. `App.vue::reconcileVideoCacheOnBoot` 快路径:清理 queued

快路径(line 225-246)核对目录存在性时,queued entry 没目录(预创建时不 ensureDir,download 才建)→ 现有只处理 `completed→corrupted`,queued 会漏。加分支:

```ts
for (const entry of Object.values(store.entries)) {
  const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
  const exists = await checkDir(dir)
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
  // ... 目录存在的 reconcileEntry 逻辑不变
}
```

**慢路径**(line 167-213 扫盘重建)天然清理:queued entry 无 `_meta.json`(没下任何东西)→ 扫不到 → 不进 `newEntries` → 自然丢失。无需改动。

**安全性**:reconcile 只在 `onLaunch` 启动时跑,此时无 worker 在跑,不会误删正在接管的 queued。

### 7. `pages-sub/my-video-cache/components/CacheItem.vue`:queued 适配(二级页)

批量预创建的 queued entry 会出现在二级页(`show/index.vue::lookupShow` 返回所有 entries 含 queued),现有 CacheItem `statusMeta` switch(line 46-61)无 `queued` 分支 → 落入 `default → { label: '未知' }`,**显示"未知"是 bug**。需适配:

**statusMeta 加 queued 分支**:
```ts
case 'queued':
  return { label: '排队中', tone: 'busy' }
```

**模板 wd-tag 加 queued**(line 190-199 的 tag 链):
```html
<wd-tag v-else-if="entry.status === 'queued'" type="primary" plain custom-class="meta-tag">排队中</wd-tag>
```

**操作区(foot)对 queued 只读**:queued 集是批量任务的一部分,二级页操作会破坏批量(`removeOne` 删 entry → worker 取到该集时 `lookup` 返回 undefined → 新建重下,竞态)。故 queued 集的 foot 操作区(删除/继续/暂停/播放)**整体隐藏**,只显示信息 + "排队中" tag。集变 completed/partial 后操作按钮自动恢复(现有 v-if 条件天然适配)。

```html
<!-- foot 操作行:queued 状态隐藏(批量任务进行中,二级页不干预) -->
<view v-if="entry.status !== 'queued'" class="foot">
  <!-- ...现有删除/继续/暂停/播放按钮不变... -->
</view>
```

**status-pulse 对 queued 也显示**(跟 downloading 一致,视觉提示"在批量任务中"):
```html
<view v-if="entry.status === 'downloading' || entry.status === 'queued'" class="status-pulse" />
```

## 边界处理

| 场景 | 处理 |
|---|---|
| 单集下载失败(网络/源) | 标 partial,**继续下一集**(不阻塞整批);results 计入失败 |
| 磁盘不足(`checkDiskBeforeDownload`) | download() 返回 reason 含「磁盘」→ worker 设 `ctrl.cancelled=true` 停整批 + toast「磁盘不足,已下载 X 集」;已下保留 |
| 已选中已缓存集(downloading/completed) | worker 取到时先 lookup,已 downloading/completed → 计 ok=true(reason='已在缓存中')跳过,不重下、不计入失败 toast |
| 已选中 partial 集(resumeShow / 混合) | download() 不命中 early-return(只跳 downloading/completed)→ 续下,复用现有续下逻辑(扫盘跳过已下段) |
| 批量中用户离开详情页 | 下载后台继续(`useVideoCache` 单例,composable 状态不随页面销毁);进缓存页 ShowCard 可见进度 + 取消 |
| 批量中 scope B 触发(WiFi→移动) | `cancelAllBatches('wifi')` 停 worker + 清 queued;`pauseAllForWifi` 把 downloading→partial+wifi;切回 WiFi 用户手动续(scope C 否决,跟 WiFi-only spec 一致) |
| 同剧重复发起批量(已有批量在跑) | `isBatchRunning` → toast「该剧正在批量下载」拒绝(详情页 / ShowCard 两入口都查) |
| 不同剧同时批量 | 允许(per-show 独立 controller + 独立 worker pool);段级共享 `downloadQueue` 全局 2 并发自动限流 |
| 强杀 APP 重启 | queued entry 无目录 → 快路径 `store.remove`;partial/completed 走现有 reconcile 校准 |
| 选 0 集 | 「下载已选」按钮 `disabled` 态,`onDownloadSelected` 开头 `if (!selected.length) return` 兜底 |
| N>20 | `uni.showModal` 确认占用(取消则中止);不阻拦 |
| 用户取消批量时 worker 正在 await download | `downloadQueue.cancel(epKey)` 让 download throw → catch(`interruptReason` 已是 'user',守卫保留)→ worker 循环见 `cancelled=true` 退出 |
| 取消时 worker 正在 `await download`(该集已 lookup 过) | cancel 在 worker `await download` 期间发生时,该集 download 已启动(downloadQueue.resume/checkDisk/upsert 等),无法中断 → 这 1 集会继续下载完(scope B 场景下即在移动网络下)。该集完成后 worker 循环顶 `while(!cancelled)` 退出,不再取新集。**首版接受**(1 集窗口,影响极小;彻底修复需 download 接受 isCancelled 回调,复杂度不值) |
| 批量预创建 queued 后,该集被外部(二级页 CacheItem)单集下载 | 二级页单集 download 命中 early-return(此时已是 downloading,因 worker 接管)/ 或 queued 时被 worker 接管。竞态窗口极小,且 download 是幂等 early-return,最坏情况是「已在缓存中」 |

## 验证清单(手动)

项目有 vitest(`package.json` test 脚本),但批量流程涉及 `uni.showModal`/`downloadQueue`/`plus.io` 等 uni 环境依赖,mock 成本高。**首版以手动验证为主**;`ensureWifiConfirmed` 涉及弹窗不易单测,但 worker pool 的并发/取消逻辑可考虑抽纯函数单测(见改动清单可选项)。

- [ ] 详情页点「批量下载」→ 进入多选模式,默认全选,ep 卡片显示选中勾,右上角单集图标隐藏
- [ ] 取消勾选若干集 → 「下载已选 N 集」按钮计数更新;选 0 集时按钮禁用
- [ ] 点「下载已选」→ 退出多选模式,toast「已加入下载 N 集」
- [ ] WiFi 下(开关 ON)批量下载 → 不弹窗,正常下载
- [ ] 4G 下(开关 ON)批量下载 → 弹窗一次(不是 N 次),确认=继续,取消=中止
- [ ] 批量下 10 集 → ShowCard 即时显示「10 集下载中」,`queuedEpisodes`/`downloadingEpisodes` 正确(3 下载 + 7 排队 → 渐变为 0 排队 + 多 completed)
- [ ] 批量下 25 集 → 弹「占用较多空间」确认窗
- [ ] 批量下载中,ShowCard 显示「取消下载」按钮;点击 → downloading 降级 partial、queued 消失、completed 保留
- [ ] ShowCard「继续下载」(该剧有 partial、无 downloading/queued)→ 续下 partial 集
- [ ] 同剧批量下载中,再次在详情页/ShowCard 触发 → toast「该剧正在批量下载」拒绝
- [ ] 批量下载中 WiFi→4G 切换(开关 ON)→ 批量停(downloading→partial+wifi、queued 消失)+ toast
- [ ] 磁盘不足触发 → 批量停 + toast「磁盘不足」,已下保留
- [ ] 强杀 APP 重启 → queued entry 被清理(快路径 `store.remove`),无僵尸「排队中」
- [ ] 单集失败(模拟某集源挂)→ 该集 partial,其余继续,toast「失败 X 集」
- [ ] 集级并发回归:批量下 6 集,观察同时只有 3 集 downloading(段级共享 downloadQueue 2 并发)

## 改动清单

| 操作 | 文件 | 行数估计 |
|---|---|---|
| 改 | `src/stores/video-cache.ts`(`CacheStatus` 加 `queued`) | +1 行 |
| 改 | `src/composables/useVideoCache.ts`(`ensureWifiConfirmed` + `download` 加参数 + `batchDownload` + `cancelBatch` + `cancelAllBatches` + `isBatchRunning` + `resumeShow` 改造 + `ShowAgg.queuedEpisodes` + `shows` 聚合) | +95 行 |
| 改 | `src/pages-sub/detail/index.vue`(批量入口 + 多选模式 + 底部操作栏 + `cacheIconFor` queued 分支 + 样式) | +85 行 |
| 改 | `src/pages-sub/my-video-cache/components/ShowCard.vue`(`statusMeta` queued + 取消/继续按钮 + 样式) | +40 行 |
| 改 | `src/pages-sub/my-video-cache/components/CacheItem.vue`(二级页 queued 适配:statusMeta + tag + foot 只读) | +12 行 |
| 改 | `src/App.vue`(scope B 回调加 `cancelAllBatches`) | +3 行 |
| 改 | `src/App.vue::reconcileVideoCacheOnBoot` 快路径(queued 清理分支) | +6 行 |
| 可选 | `src/utils/cache-video/__tests__/batch.test.ts`(worker pool 并发/取消纯逻辑单测,若抽出可测部分) | ~40 行 |
| **合计(不含可选测试)** | | **~242 行** |

## 不做的事(明确排除)

- 不做清晰度选择 UI(默认最高 BANDWIDTH)
- 不做跨剧批量 / 跨线路批量(一次只下当前线路)
- 不持久化批量任务(强杀后 queued 清理,重新发起)
- 不做集级并发数可配置(写死 3)
- 不做批量删除(现有 `removeShow` / 二级页逐集删够用)
- 不做 scope C(切回 WiFi 自动续批量)—— 跟 WiFi-only spec 一致,用户手动续
- 不抽 `downloadCore`(`download` 加参数足够,复用现有 early-return/upsert/catch)
- 不在 H5 端显示批量入口
- 不做"暂停批量"(只有"取消";暂停/续下走单集 partial + resumeShow)
