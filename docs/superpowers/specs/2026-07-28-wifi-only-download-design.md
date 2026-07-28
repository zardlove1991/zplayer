# 视频缓存 WiFi-only 下载（流量保护）

**日期**：2026-07-28
**状态**：设计已确认，待写实施计划
**backlog**：`docs/backlog.md` §1
**复杂度**：~120 行

## 背景

视频缓存功能让用户把整集/整剧下载到本地。当前下载没有任何流量保护——用户在 4G/5G 下点下载，几个 G 的流量直接走移动网络，月底账单炸。

需要"仅 WiFi 下载"开关：开启后，非 WiFi 网络下对下载做约束。

## 目标

- 用户可开启"仅 WiFi 下载"开关（**默认 ON**）
- **scope A（下载前）**：开关 ON + 当前非 WiFi → 点下载时弹窗二次确认。确认=继续下载，取消=不下
- **scope B（下载中）**：开关 ON + 下载中 WiFi→移动网络切换 → 自动暂停下载 + 标记中断原因
- 网络类型分类清晰：WiFi/有线算"非计费"不触发；移动网络/未知算"计费"触发

## 非目标

- **scope C（切回 WiFi 自动续）**：YAGNI。切回 WiFi 不自动恢复下载，用户手动续下（走 scope A 检查）
- 4G→3G 等移动网络间切换不触发 scope B（用户已知在移动网络）
- 不 abort 已 running 的下载分片（pause 只阻止拉新分片，running 的跑完即止）
- H5 端不显示开关（缓存本身 H5 不支持）

## Scope 决策

| 决策点 | 选项 | 选定 | 理由 |
|---|---|---|---|
| 开关默认值 | ON / OFF | **ON** | 流量保护是默认需求，用户主动关才允许移动网络静默下载 |
| scope A 行为 | 硬拒绝 / 弹窗确认 | **弹窗确认** | 用户 2026-07-28 反馈：非 WiFi 也允许下载，但要弹窗提示让用户知情决策 |
| scope B 行为 | pause / 弹窗 / 不管 | **pause** | 下载常在后台跑，弹窗后台显示不了；pause 是可靠的数据层保护 |
| scope C（切回自动续） | 做 / 不做 | **不做** | 跟"用户手动续下"流程冲突，YAGNI |
| 触发条件 | 任何非WiFi / WiFi→非WiFi 切换 | **WiFi→非WiFi 切换** | 不跟 scope A 冲突（用户 4G 确认下载后持续 4G 不打断）；4G→3G 不打扰 |
| 网络分类 | 严格 / 宽松 | **宽松**（wifi+ethernet 算非计费） | 平板/盒子插网线跟 WiFi 同语义 |
| unknown 处理 | 算 WiFi / 算移动 | **算移动**（保守） | 不知道就保护 |
| 网络监听架构 | 集中式 / 分布式 / composable | **分布式** | YAGNI，scope A 用 getNetworkType，scope B 用 onNetworkStatusChange，不维护全局状态 |

## 架构

```
setting.wifiOnlyDownload (ref<boolean>, 默认 true, persist)
        │
        ├── scope A: useVideoCache.download() 入口
        │   1. await getCurrentNetworkType()
        │   2. isMeteredNetwork(type)?
        │   3. metered + 开关 ON → uni.showModal 弹窗
        │      ├── 确认 → 继续 download
        │      └── 取消 → return { ok: false, reason: '用户已取消' }
        │
        └── scope B: App.vue onLaunch 注册 onNetworkStatusChange
            1. 回调拿到 { networkType }
            2. 模块级 prevNetworkType 判断 isNonMetered(prev) && isMetered(curr)
            3. 切换 + 开关 ON → 触发 pause（实现用 cancel 清 job，非 queue.pause）
               a. useVideoCache().pauseAllForWifi()
                  - downloadQueue.cancel(each ep)  // 清 pending/running job + 设 cancelledKeys
                  - downloading entries → partial + interruptReason='wifi' + 写 _meta.json
               b. toast「已切换到移动网络，下载已暂停」（前台）
            4. 更新 prevNetworkType
```

### 共享工具（新建 `src/utils/cache-video/network.ts`）

```ts
/** 非计费网络类型（不触发流量保护） */
export function isNonMetered(networkType: string): boolean {
  return networkType === 'wifi' || networkType === 'ethernet'
}

/** 计费网络类型（触发流量保护）。unknown 也算计费（保守）；none 不算（无网络下载本就失败）。 */
export function isMetered(networkType: string): boolean {
  return !isNonMetered(networkType) && networkType !== 'none'
}

/** 获取当前网络类型（uni.getNetworkType 的 Promise 封装，失败兜底 unknown） */
export function getCurrentNetworkType(): Promise<string> {
  return new Promise((resolve) => {
    uni.getNetworkType({
      success: (res: any) => resolve(res.networkType || 'unknown'),
      fail: () => resolve('unknown'),
    })
  })
}
```

## 详细设计

### 1. `src/stores/setting.ts`：加开关字段

```ts
const wifiOnlyDownload = ref(true)

return {
  themeColorValue,
  wifiOnlyDownload,        // 新增
  currentThemeColor,
  setThemeColor,
}
```

`persist: true` 自动持久化。老用户持久化数据无此字段，pinia-plugin-persistedstate 用 ref 默认值 `true` 填充。`wd-switch` 直接 `v-model="settingStore.wifiOnlyDownload"`，不必单独 setter。

### 2. `src/stores/video-cache.ts`：扩展 interruptReason 类型

line 38-41 类型从 `'user' | 'network' | null` 改为：

```ts
interruptReason?: 'user' | 'network' | 'wifi' | null
```

### 3. `src/utils/cache-video/network.ts`：新建（见架构节代码）

### 4. `src/composables/useVideoCache.ts`：scope A 检查 + pauseAllForWifi 导出

**scope A**：在 `download()` 入口 `isSupported()` 检查后（line 79 之后）插入：

```ts
async function download(input: DownloadInput): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isSupported()) return { ok: false, reason: '当前平台不支持视频缓存' }

  // === scope A: WiFi-only 流量保护 ===
  const settingStore = useSettingStore()
  if (settingStore.wifiOnlyDownload) {
    const networkType = await getCurrentNetworkType()
    if (isMetered(networkType)) {
      const { confirm } = await uni.showModal({
        title: '当前使用移动网络',
        content: '下载将消耗较多流量，是否继续？',
        confirmText: '继续下载',
        cancelText: '取消',
      })
      if (!confirm) return { ok: false, reason: '用户已取消' }
    }
  }
  // === scope A 结束 ===
  // 注：调用方收到 reason='用户已取消' 时不 toast（用户主动操作，提示多余）；
  // 其他 reason（磁盘不足/不支持等系统拒绝）保持现有 toast 行为。
  // 关键：用户已授权此次下载（WiFi 免确认 / 移动确认），必须覆盖 scope B 可能遗留的
  // queue.pause()——queue.pause() 是粘性的（queue.ts:142 只置 flag，不自动恢复），
  // 不 resume 的话续下会卡死（tick 因 paused 不拉 job，enqueueEpisode 永不完成）。
  downloadQueue.resume()

  const diskBlock = await store.checkDiskBeforeDownload()
  if (diskBlock) return { ok: false, reason: diskBlock }
  // ... 其余 early return 不变
}
```

**弹窗用 `uni.showModal` 而非 `wd-message-box`** 的理由：
- `wd-message-box`（useMessage）需要页面组件上下文，在 composable 的 async 流程里调用时序复杂
- `uni.showModal` 是原生 API，Promise 化干净，跨平台一致
- 跟同项目 `onClearCache`（`my/index.vue:303`）风格一致

需要新增 import：
```ts
import { useSettingStore } from '@/stores/setting'
import { isMetered, getCurrentNetworkType } from '@/utils/cache-video/network'
```

**pauseAllForWifi 导出**：scope B 触发时调用，把 entry 状态/写盘逻辑封在 useVideoCache 里，App.vue 只负责监听：

```ts
function pauseAllForWifi(): void {
  const downloading = Object.values(store.entries).filter(e => e.status === 'downloading')
  if (downloading.length === 0) return
  for (const e of downloading) {
    // 用 cancel 而非 pause：清 queue 里该 ep 的 pending/running job + 设 cancelledKeys。
    // 若只 pause 不清 job，续下时 resume() 会拉起旧 pending job + 新 enqueueEpisode 又入队
    // → 重复下载同段 + 两个 downloadM3U8 async 竞争。cancel 跟 onPause 一致，
    // 续下时 enqueueEpisode 内部 clearCancellation 清标记后干净入队。
    // 代价：在途 running 分片被 abort（浪费半个分片），可接受。
    downloadQueue.cancel(e.key)
    e.status = 'partial'
    e.interruptReason = 'wifi'
    const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
    patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'wifi' })
      .catch(err => console.warn(`[wifi-only] 写盘失败 ${e.key}:`, err))
  }
}

return {
  // ... 现有导出
  pauseAllForWifi,   // 新增
}
```

**entry 状态决策**：scope B pause 后，entry 从 `downloading` 改成 `partial` + `interruptReason='wifi'`。理由：
- `downloading` 在 UI 上是"进行中"，pause 后留 `downloading` 误导
- `partial` 让 CacheItem 显示"不完整"标签 + "继续"按钮（跟现有 user/network 中断一致——CacheItem 当前**不读 interruptReason**，`statusMeta` 只看 `status`）
- `interruptReason='wifi'` 作为数据层标记，供 toast 即时提示 + 未来 UI 细分（当前不强制做 UI 文案分支，YAGNI；与现有 `'user'`/`'network'` 同等待遇）
- 跟 `cancel()`（`useVideoCache.ts:386-397`）的 `'user'` 中断模式一致

### 5. `src/App.vue`：scope B 网络监听

在 `onLaunch`（line 13-23）内追加注册。模块级 `prevNetworkType` 变量避免重复触发：

```ts
import { isNonMetered, isMetered } from '@/utils/cache-video/network'
import { useVideoCache } from '@/composables/useVideoCache'  // 静态 import → 同步调用

let prevNetworkType: string | null = null

onLaunch(() => {
  // ... 现有 syncNativeTabBarStyle / reconcile / health 代码...

  // === scope B: WiFi-only 下载中切换保护（仅 APP，H5 无缓存不监听） ===
  // #ifdef APP-PLUS
  uni.getNetworkType({
    success: (res: any) => { prevNetworkType = res.networkType || 'unknown' },
    fail: () => { prevNetworkType = 'unknown' },
  })
  uni.onNetworkStatusChange((res: any) => {
    const curr = res.networkType || 'unknown'
    try {
      const settingStore = useSettingStore()
      if (
        prevNetworkType !== null
        && settingStore.wifiOnlyDownload
        && isNonMetered(prevNetworkType)
        && isMetered(curr)
      ) {
        // WiFi → 移动网络 切换 + 开关 ON：暂停所有下载
        // 静态 import → 同步调用，避免动态 import .then() 的异步窗口
        // （prevNetworkType 已更新但 pause 还没执行）和 unhandled rejection 风险
        useVideoCache().pauseAllForWifi()
        uni.showToast({ title: '已切换到移动网络，下载已暂停', icon: 'none' })
      }
    }
    catch (err) {
      console.warn('[wifi-only] onNetworkStatusChange 处理异常:', err)
    }
    // 无论是否触发 pause，都更新 prevNetworkType
    prevNetworkType = curr
  })
  // #endif
})
```

**静态 import `useVideoCache`**：App.vue 顶层已静态 import 多个 `@/utils/cache-video/*` 模块（paths/fs/reconcile/persist，见 line 7-10），H5 端正常求值——所以"useVideoCache 顶层 import 会引 plus.io 炸 H5"的担忧**不成立**。静态 import 让 `onNetworkStatusChange` 回调能**同步**调用 `pauseAllForWifi()`，避免动态 import `.then()` 的异步窗口（prevNetworkType 已更新但 pause 还没执行）和 unhandled rejection 风险。整段监听用 `#ifdef APP-PLUS` 包裹，H5 端不注册（缓存本身 H5 不支持，注册了也是空跑 + 可能误触空 pause）。

### 6. `src/pages/my/index.vue`：设置开关 UI

在"数据" section（line 96-112，`#ifdef APP-PLUS`）内，"视频缓存"入口（line 101-110）下方加一行：

```html
<!-- #ifdef APP-PLUS -->
<view class="section">
  <view class="section-bar">
    <text class="section-label">数据</text>
  </view>
  <view class="setting-row" @tap="goToVideoCache">
    <!-- 现有视频缓存入口不变 -->
  </view>
  <view class="setting-row">
    <text class="setting-label">仅 WiFi 下载</text>
    <wd-switch
      v-model="settingStore.wifiOnlyDownload"
      size="22px"
      :active-color="currentThemeColor.primary"
    />
  </view>
</view>
<!-- #endif -->
```

script 里加：
```ts
import { useSettingStore } from '@/stores/setting'
const settingStore = useSettingStore()
```

复用现有 `.setting-row` / `.setting-label` 样式，跟"自动下一集"开关（`my/index.vue:166-169`）视觉一致。

## 数据流

### scope A（用户点下载）

```
用户点下载
  → useVideoCache.download(input)
  → isSupported() 检查
  → [新] settingStore.wifiOnlyDownload?
       ├── false → 跳过，继续下载流程
       └── true → await getCurrentNetworkType()
                   → isMetered(type)?
                      ├── false (wifi/ethernet/none) → 跳过，继续下载
                      └── true (4g/5g/unknown) → uni.showModal 二次确认
                                 ├── confirm → 继续下载
                                 └── cancel → return { ok: false, reason: '用户已取消' }
  → checkDiskBeforeDownload()
  → ... 其余流程不变
```

### scope B（下载中切换）

```
网络变化 (WiFi → 4G)
  → uni.onNetworkStatusChange 回调
  → isNonMetered(prev=wifi) && isMetered(curr=4g) && 开关 ON?
       ├── 是 → useVideoCache().pauseAllForWifi()
       │         → downloadQueue.cancel(each ep)  // 清 pending/running job，非 pause
       │         → downloading entries → partial + interruptReason='wifi'
       │         → 写 _meta.json (fire-and-forget)
       │         → toast「已切换到移动网络，下载已暂停」
       └── 否 → no-op
  → prevNetworkType = curr
```

## 边界处理

| 场景 | 处理 | 理由 |
|---|---|---|
| `getNetworkType` 返回 `unknown` | scope A 弹窗 / scope B 触发 pause | 保守：不知道就保护 |
| `getNetworkType` 返回 `none`（无网络） | `isMetered=false`：scope A 跳过弹窗（下载随后失败走 catch）；scope B 不 pause | 无网络下载本来就失败，不必 pause 制造混乱 |
| `ethernet`（有线） | `isNonMetered=true`，跟 WiFi 同 | 平板/盒子插网线不计流量 |
| scope B 时 queue 有 running 分片 | `cancel()` abort running（跟 onPause 一致），pending 清干净 | pause 不清 pending 会让续下重复下载（旧 pending + 新 enqueueEpisode 撞同段）；cancel 干净，abort 仅浪费半个分片 |
| **scope B 后用户续下**（关键） | scope B 用 `cancel` 清 job + 设 cancelledKeys；续下 `enqueueEpisode` 入队前 `clearCancellation`（enqueue.ts:53）清标记，干净入队 | 若用 `pause` 不清 job，续下 `resume()` 拉旧 pending + 新 enqueueEpisode 又入队 → 重复下载同段 + 两个 downloadM3U8 async 竞争。`download()` 入口仍调 `resume()` 作防御（万一 queue 被别处 pause） |
| 用户 4G 确认下载后持续 4G | `onNetworkStatusChange` 不触发（无切换）→ 不 pause | 跟 scope A 不冲突，用户已授权 |
| 4G→3G（移动网络间切换） | `isMetered(prev=4g)=true` → 不满足 `isNonMetered(prev)` → 不触发 | 用户已知在移动网络，不打扰 |
| 4G 确认下载后切 WiFi 再切回 4G | WiFi→4G 会触发 pause | 保守：用户需重新确认。可接受（不引入"已授权"flag） |
| 切回 WiFi | `isMetered(curr=wifi)=false` → 不满足条件 → no-op；不自动 resume | scope C 否决 |
| 用户手动续下被 wifi pause 的 entry | 走 scope A 检查：当前 WiFi → 直接续；当前移动 → 弹窗确认 | 复用 scope A 流程 |
| `onNetworkStatusChange` 回调抛错 | try/catch 兜底，仍更新 prevNetworkType | 避免回调链中断 + 下次判断错位 |
| H5 端 | 开关 `#ifdef APP-PLUS` 隐藏；download() 里 `isSupported()` 已先返回 false 拦截 H5 | 缓存 H5 不支持 |
| 启动时 prevNetworkType 未初始化（onNetworkStatusChange 比 getNetworkType 回调先到） | `prevNetworkType === null` 时跳过 pause 判断，只更新 prev | 避免启动瞬间误触发 |
| **scope B pause 后用户续下**（关键） | `download()` 入口 scope A 通过后调 `downloadQueue.resume()` 覆盖 pause | `queue.pause()`（queue.ts:142）**粘性**——只置 flag 不自动恢复；不 resume 则续下卡死（tick 不拉 job，enqueueEpisode 永不完成） |
| scope B 触发但无 downloading entries（用户没下载时网络切换） | `pauseAllForWifi` 开头守卫：无 downloading entries 直接 return，不 pause | 避免空 queue 误伤 pause；双重保险（即便误触，download 入口 resume 也能兜底） |
| resume 拉起其他 ep 残留 pending job | scope B 只 pause 不 cancel，其他 ep 的 pending job 留在 queue.jobs；用户续下任一 ep 触发 resume 时，所有 pending 被一起拉起，其他 ep 被动续下 | **首版接受**（用户已授权移动网络下载，多集续下符合"继续"语义）。精确单集控制（按 epKey resume/cancel）留给 backlog §3 批量下载 |
| batch 场景（`resumeShow` / 未来多集批量下载） | 当前 `resumeShow` **0 调用方**（query_graph 确认，是待用功能）；首版 scope A 只覆盖单集 download 入口 | 批量场景下移动网络会弹 N 次窗，待 backlog §3 实现时统一做"批量入口一次确认 + download 加 skipWifiCheck 参数" |

## 验证清单（手动）

项目**有 vitest**（`package.json` line 20-21 test 脚本 + `src/utils/cache-video/__tests__/` 已有 `resume-cached-bytes.test.ts`/`cover.test.ts`；CLAUDE.md"项目未配置测试运行器"过时了）。但 scope A/B 涉及 `uni.showModal`/`uni.onNetworkStatusChange`/`plus.io` 等 uni 环境依赖，mock 成本高。**首版以手动验证为主**；`network.ts` 的 `isMetered`/`isNonMetered` 是纯函数，顺手补单测（见改动清单）。

- [ ] 开关默认 ON（首次安装/清数据后）
- [ ] WiFi 下点下载（开关 ON）→ 不弹窗，正常下载
- [ ] 4G 下点下载（开关 ON）→ 弹窗「当前使用移动网络」，确认=继续下，取消=返回且不下载
- [ ] 4G 下点下载（开关 OFF）→ 不弹窗，直接下载
- [ ] WiFi 下载中切 4G（开关 ON）→ queue pause + entry 改 partial（CacheItem 显示"不完整"）+ toast「已切换到移动网络，下载已暂停」
- [ ] 4G 确认下载后切 WiFi → 不 pause、不自动 resume
- [ ] 4G 下载中切 3G（开关 ON）→ 不触发 pause（移动网络间切换）
- [ ] ethernet 网络 → 当 WiFi 处理（不弹窗、不 pause）
- [ ] unknown 网络 → 当移动网络处理（弹窗）
- [ ] 关掉开关后，4G 下点下载不再弹窗
- [ ] 重启 APP，开关状态保持（persist 验证）
- [ ] 被 wifi pause 的 entry，手动点续下 → WiFi 下直接续 / 移动网络下弹窗
- [ ] **竞态回归**：scope B 触发后续下，下载能真正跑起来（不卡死在 paused queue）——验证 `download()` 入口 `resume()` 生效
- [ ] **空 queue 误伤回归**：没在下载时 WiFi→4G 切换，不 pause queue（`pauseAllForWifi` 守卫）；随后点下载能正常跑

## 改动清单

| 操作 | 文件 | 行数估计 |
|---|---|---|
| 新增 | `src/utils/cache-video/network.ts` | ~25 行 |
| 新增 | `src/utils/cache-video/__tests__/network.test.ts`（isMetered/isNonMetered/边界纯函数单测） | ~25 行 |
| 改 | `src/stores/setting.ts` | +5 行 |
| 改 | `src/stores/video-cache.ts` | +1 行（类型） |
| 改 | `src/composables/useVideoCache.ts`（scope A + pauseAllForWifi 导出） | +30 行 |
| 改 | `src/App.vue`（onLaunch 注册监听） | +25 行 |
| 改 | `src/pages/my/index.vue`（开关 UI） | +10 行 |
| 改 | download() 调用方（`CacheItem.onResume` 等所有点）：reason='用户已取消' 守卫不 toast | +~5 行 |
| 改 | `src/utils/cache-video/queue.ts`（无需改，复用现有 pause/resume） | 0 行 |
| **合计** | | **~125 行** |

## 不做的事（明确排除）

- 不做 scope C（切回 WiFi 自动续）
- 不做 4G→3G 等 WiFi 外的网络切换监听
- 不 abort running 分片
- 不在 H5 端显示开关
- 不加"本次允许/总是允许"记忆（开关本身已经是全局控制）
