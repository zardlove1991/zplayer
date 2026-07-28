# WiFi-only 下载（流量保护）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **用户偏好（覆盖 skill 默认）：**
> - **不 commit**：每个 task 末尾**不执行** `git commit`，全部改完后由用户统一组织提交。plan 里"提交检查点"仅作人工 review 用。
> - **实现阶段不做 type-check**：验证用 `pnpm lint`（轻量）+ `pnpm test`（vitest）+ 真机手动，**不跑** `pnpm type-check`（噪音大，留到收尾）。
> - **代码用户自己写**：plan 是给用户照着实施的参考文档，不是自动执行脚本。

**Goal:** 给视频缓存加"仅 WiFi 下载"开关（默认 ON）：非 WiFi 点下载弹窗二次确认（scope A）；下载中 WiFi→移动切换自动暂停（scope B）。

**Architecture:** 分布式网络监听——scope A 在 `useVideoCache.download()` 入口用 `getNetworkType` 查询；scope B 在 `App.vue onLaunch` 注册 `onNetworkStatusChange`。共享 `network.ts` 纯函数判断计费/非计费。关键防卡死：`download()` 入口 `queue.resume()` 覆盖 scope B 的粘性 pause。

**Tech Stack:** Vue 3 + uni-app + Pinia（persist）+ wot-design-uni（wd-switch）+ vitest（纯函数单测）

**Spec:** `docs/superpowers/specs/2026-07-28-wifi-only-download-design.md`

---

## 文件结构

| 文件 | 责任 | 操作 |
|---|---|---|
| `src/utils/cache-video/network.ts` | 网络类型判断纯函数（`isMetered`/`isNonMetered`）+ `getCurrentNetworkType` 封装 | 新建 |
| `src/utils/cache-video/__tests__/network.test.ts` | 纯函数单测（TDD） | 新建 |
| `src/stores/setting.ts` | `wifiOnlyDownload` 开关字段（默认 true，persist） | 改 |
| `src/stores/video-cache.ts` | `interruptReason` 类型加 `'wifi'` | 改 |
| `src/composables/useVideoCache.ts` | scope A 检查 + `queue.resume()` + `pauseAllForWifi` 导出 | 改 |
| `src/App.vue` | `onLaunch` 注册 scope B 网络监听（`#ifdef APP-PLUS`） | 改 |
| `src/pages/my/index.vue` | "数据" section 加 `wd-switch` 开关 UI | 改 |
| `src/pages-sub/my-video-cache/components/CacheItem.vue` | `onResume` reason 守卫 + toast 时序修正 | 改 |
| `src/pages-sub/player/index.vue` | `onCacheCurrent` reason 守卫 | 改 |

---

## Task 1: 新建 `network.ts` 纯函数 + 单测（TDD）

**Files:**
- Create: `src/utils/cache-video/network.ts`
- Test: `src/utils/cache-video/__tests__/network.test.ts`

- [ ] **Step 1: 写失败的单测**

创建 `src/utils/cache-video/__tests__/network.test.ts`：

```ts
import { describe, it, expect } from 'vitest'
import { isMetered, isNonMetered } from '../network'

describe('cache-video/network', () => {
  describe('isNonMetered', () => {
    it('wifi 和 ethernet 算非计费', () => {
      expect(isNonMetered('wifi')).toBe(true)
      expect(isNonMetered('ethernet')).toBe(true)
    })

    it('移动网络 / unknown / none 不算非计费', () => {
      for (const t of ['2g', '3g', '4g', '5g', 'unknown', 'none']) {
        expect(isNonMetered(t)).toBe(false)
      }
    })
  })

  describe('isMetered', () => {
    it('移动网络 + unknown 算计费（保守）', () => {
      for (const t of ['2g', '3g', '4g', '5g', 'unknown']) {
        expect(isMetered(t)).toBe(true)
      }
    })

    it('wifi / ethernet / none 不算计费', () => {
      // none 不算计费：无网络时下载本就失败，不必 pause 制造混乱
      expect(isMetered('wifi')).toBe(false)
      expect(isMetered('ethernet')).toBe(false)
      expect(isMetered('none')).toBe(false)
    })

    it('isMetered 与 isNonMetered 互斥（除 none）', () => {
      for (const t of ['wifi', 'ethernet', '2g', '3g', '4g', '5g', 'unknown']) {
        expect(isMetered(t)).toBe(!isNonMetered(t))
      }
    })
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm test:run -- network`
Expected: FAIL，错误信息含 `Failed to resolve import '../network'` 或 `isMetered is not defined`。

- [ ] **Step 3: 写最小实现**

创建 `src/utils/cache-video/network.ts`：

```ts
/**
 * 网络类型判断 + uni.getNetworkType 封装。
 * scope A（下载前检查）和 scope B（下载中切换）共用，避免逻辑重复。
 */

/** 非计费网络类型（不触发流量保护）：wifi + ethernet（有线，平板/盒子插网线）。 */
export function isNonMetered(networkType: string): boolean {
  return networkType === 'wifi' || networkType === 'ethernet'
}

/**
 * 计费网络类型（触发流量保护）。
 * unknown 也算计费（保守：不知道就保护）。
 * none 不算（无网络时下载本就失败，pause 制造混乱无意义）。
 */
export function isMetered(networkType: string): boolean {
  return !isNonMetered(networkType) && networkType !== 'none'
}

/**
 * 获取当前网络类型（uni.getNetworkType 的 Promise 封装）。
 * 失败兜底 'unknown'（保守，让 scope A/B 按移动网络处理）。
 *
 * 注：uni 在 APP/H5 运行时存在，vitest 单测不 import 此函数（只测纯函数）。
 */
export function getCurrentNetworkType(): Promise<string> {
  return new Promise((resolve) => {
    uni.getNetworkType({
      // @ts-expect-error uni-app 类型在测试环境缺失
      success: (res: { networkType: string }) => resolve(res.networkType || 'unknown'),
      fail: () => resolve('unknown'),
    })
  })
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm test:run -- network`
Expected: PASS，5 个 it 全绿。

- [ ] **Step 5: 检查点（人工 review）**

确认 `isMetered('none') === false`（无网络不触发 pause），`isMetered('unknown') === true`（保守）。

---

## Task 2: `setting` store 加 `wifiOnlyDownload` 字段

**Files:**
- Modify: `src/stores/setting.ts:21-43`

- [ ] **Step 1: 加字段**

在 `useSettingStore` 的 setup 函数里（line 24 `const themeColorValue = ref('green')` 下方）加：

```ts
/** 仅 WiFi 下载开关（默认 ON）。ON 时：非 WiFi 点下载弹窗确认；下载中 WiFi→移动切换自动暂停。 */
const wifiOnlyDownload = ref(true)
```

- [ ] **Step 2: 加入 return**

把 return 对象（line 34-38）改成：

```ts
return {
  themeColorValue,
  wifiOnlyDownload,
  currentThemeColor,
  setThemeColor,
}
```

- [ ] **Step 3: 检查点**

`persist: true`（line 41）已配置，新字段自动持久化。老用户升级后 persisted state 无此字段，pinia-plugin-persistedstate 浅合并保留 ref 默认值 `true`。

`wd-switch` 会直接 `v-model="settingStore.wifiOnlyDownload"`（Task 6），不需 setter。

---

## Task 3: `video-cache` store `interruptReason` 类型加 `'wifi'`

**Files:**
- Modify: `src/stores/video-cache.ts:38-41`

- [ ] **Step 1: 扩展类型**

把 line 41 的类型从：

```ts
interruptReason?: 'user' | 'network' | null
```

改成：

```ts
/** 'wifi': 下载中 WiFi→移动网络切换被自动暂停（scope B） */
interruptReason?: 'user' | 'network' | 'wifi' | null
```

- [ ] **Step 2: 检查点**

确认 line 38-40 的注释也补上 `'wifi'` 分支说明（可选，便于后续维护）：

```ts
/** 断点续下:区分中断原因(供 UI 文案)。null 表示非中断状态(下载中/已完成/不完整但没标中断)。
 *  - 'user': 用户主动取消 → toast "已暂停,下次可继续"
 *  - 'network': 网络/超时自动中断 → toast "网络中断,已暂停可续下"
 *  - 'wifi': scope B 触发——下载中 WiFi→移动网络切换，pauseAllForWifi 自动暂停 */
```

---

## Task 4: `useVideoCache` 加 scope A 检查 + `resume()` + `pauseAllForWifi`

**Files:**
- Modify: `src/composables/useVideoCache.ts`

依赖：Task 1（network.ts）、Task 2（setting store）、Task 3（类型）。

- [ ] **Step 1: 加 import**

在文件顶部 import 块（line 17-48 区域）加两处：

a) line 17 的 store import 下方加：
```ts
import { useSettingStore } from '@/stores/setting'
```

b) line 47 的 `EPISODE_META_SCHEMA_VERSION` import 下方加：
```ts
import { isMetered, getCurrentNetworkType } from '@/utils/cache-video/network'
```

- [ ] **Step 2: `download()` 入口加 scope A 检查 + `resume()`**

在 `download` 函数里（line 78-93），把：

```ts
async function download(input: DownloadInput): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isSupported()) return { ok: false, reason: '当前平台不支持视频缓存' }

  // 磁盘严重不足时直接拒绝（阈值由 store.diskCriticalBytes 控制）。
  const diskBlock = await store.checkDiskBeforeDownload()
```

改成（在 `isSupported()` 后、`checkDiskBeforeDownload` 前插入 scope A 块）：

```ts
async function download(input: DownloadInput): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isSupported()) return { ok: false, reason: '当前平台不支持视频缓存' }

  // === scope A: WiFi-only 流量保护（下载前检查） ===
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
  // 用户已授权此次下载（WiFi 免确认 / 移动确认 / 开关 OFF）：
  // 必须覆盖 scope B 可能遗留的 queue.pause()——pause 是粘性的（queue.ts:142 只置 flag），
  // 不 resume 则续下卡死（tick 不拉 job，enqueueEpisode 永不完成）。
  downloadQueue.resume()
  // === scope A 结束 ===

  // 磁盘严重不足时直接拒绝（阈值由 store.diskCriticalBytes 控制）。
  const diskBlock = await store.checkDiskBeforeDownload()
```

> 注：`downloadQueue` 已在 line 33 import，无需重复引入。

- [ ] **Step 3: 加 `pauseAllForWifi` 函数**

在 `cancel` 函数（line 386-397）**下方**加新函数：

```ts
/**
 * scope B 触发时调用：暂停所有下载 + 标记 entries。
 * - 只在有 downloading entries 时 pause（避免空 queue 误伤）
 * - downloading entries → partial + interruptReason='wifi' + 写 _meta.json
 * - App.vue onNetworkStatusChange 监听器调用此函数，不直接摸 store
 */
function pauseAllForWifi(): void {
  const downloading = Object.values(store.entries).filter(e => e.status === 'downloading')
  if (downloading.length === 0) return
  downloadQueue.pause()
  for (const e of downloading) {
    e.status = 'partial'
    e.interruptReason = 'wifi'
    const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
    patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'wifi' })
      .catch(err => console.warn(`[wifi-only] 写盘失败 ${e.key}:`, err))
  }
}
```

> 注：`downloadQueue`/`episodeMetaPath`/`patchEpisodeMeta` 都已在文件顶部 import（line 33/40/44）。

- [ ] **Step 4: 把 `pauseAllForWifi` 加入 return 导出**

把 return 对象（line 497-508）改成（在 `resumeShow` 后加一行）：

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
}
```

- [ ] **Step 5: 跑现有测试确认没破坏**

Run: `pnpm test:run`
Expected: 现有 `resume-cached-bytes.test.ts` + `cover.test.ts` + Task 1 的 `network.test.ts` 全 PASS。

> 若 `resume-cached-bytes.test.ts` 因新增 scope A 检查失败（mock 的 download 流程现在会 await `getNetworkType`），在测试的 mock setup 里 stub `uni.getNetworkType` 返回 `wifi`（绕过弹窗）。具体 mock 写法参考该测试文件现有 `vi.stubGlobal` / `vi.mock` 模式。

- [ ] **Step 6: lint 检查**

Run: `pnpm lint -- src/composables/useVideoCache.ts src/utils/cache-video/network.ts`
Expected: 无 error（warning 可接受）。

---

## Task 5: `App.vue` 注册 scope B 网络监听

**Files:**
- Modify: `src/App.vue:1-23`（import + onLaunch）

依赖：Task 1（network）、Task 2（setting）、Task 4（pauseAllForWifi）。

- [ ] **Step 1: 加 import + 模块级 `prevNetworkType`**

在 `App.vue` 顶部 `<script setup>` 块（line 1-11 的 import 区域）加：

```ts
import { isNonMetered, isMetered } from '@/utils/cache-video/network'
import { useVideoCache } from '@/composables/useVideoCache'
```

在 import 块下方（line 12 左右，`onLaunch` 之前）加模块级变量：

```ts
/** scope B 网络切换追踪：null = 尚未初始化（避免启动瞬间误触发）。 */
let prevNetworkType: string | null = null
```

- [ ] **Step 2: `onLaunch` 内加 `#ifdef APP-PLUS` 监听块**

在 `onLaunch` 回调里（line 13-23），现有代码 `useSiteHealth().checkAllInBackground()...` 之后、闭合 `})` 之前加：

```ts
  // === scope B: WiFi-only 下载中切换保护（仅 APP，H5 无缓存不监听） ===
  // #ifdef APP-PLUS
  // 启动时初始化 prevNetworkType（onNetworkStatusChange 只在变化时回调，启动时要先拿当前值）
  uni.getNetworkType({
    success: (res: { networkType: string }) => { prevNetworkType = res.networkType || 'unknown' },
    fail: () => { prevNetworkType = 'unknown' },
  })
  uni.onNetworkStatusChange((res: { networkType: string }) => {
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
        // 静态 import → 同步调用，避免动态 import .then() 的异步窗口 + unhandled rejection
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
```

> `useSettingStore` 已在 line 2 import，无需重复。

- [ ] **Step 3: 检查点（人工 review）**

- 确认整段监听在 `#ifdef APP-PLUS` / `#endif` 内（H5 不注册，避免空跑）
- 确认 `prevNetworkType` 是模块级（`let` 在 `<script setup>` 顶层），不在 `onLaunch` 内部（否则每次 onLaunch 重置——但 onLaunch 只触发一次，影响不大；模块级更稳）
- 确认 `useVideoCache()` 在回调内同步调 `pauseAllForWifi()`（非动态 import）

---

## Task 6: `my/index.vue` 设置开关 UI

**Files:**
- Modify: `src/pages/my/index.vue:96-112`（template）+ script import

依赖：Task 2（setting store）。

> 涉及 Vue 组件修改，遵循 `<script setup>` + wot-design-uni 模式。

- [ ] **Step 1: script 加 import + 实例化**

在 `<script setup>` 块（line 223-235 的 import 区域，`usePlayerStore` import 附近）加：

```ts
import { useSettingStore } from '@/stores/setting'
```

在 line 234-235 的 store 实例化区域加：

```ts
const settingStore = useSettingStore()
```

- [ ] **Step 2: template "数据" section 加开关行**

在"数据" section（`#ifdef APP-PLUS` 块，line 97-111）内，"视频缓存"入口 `</view>`（line 110）之后、section 闭合 `</view>`（line 111）之前加一行：

```html
      <view class="setting-row">
        <text class="setting-label">仅 WiFi 下载</text>
        <wd-switch
          v-model="settingStore.wifiOnlyDownload"
          size="22px"
          :active-color="currentThemeColor.primary"
        />
      </view>
```

改完后"数据" section 应为：

```html
    <!-- #ifdef APP-PLUS -->
    <view class="section">
      <view class="section-bar">
        <text class="section-label">数据</text>
      </view>
      <view class="setting-row" @tap="goToVideoCache">
        <view class="setting-label-with-icon">
          <wd-icon name="video" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">视频缓存</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">{{ videoCacheSize }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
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

- [ ] **Step 3: 检查点**

- 复用现有 `.setting-row` / `.setting-label` 样式（line 492-507），无需新增 CSS
- 视觉对齐"自动下一集"开关（line 166-169 `wd-switch size="22px"`）
- H5 端整段在 `#ifdef APP-PLUS` 内，不显示（缓存 H5 不支持）

---

## Task 7: download 调用方加 reason 守卫

**Files:**
- Modify: `src/pages-sub/my-video-cache/components/CacheItem.vue:119-138`
- Modify: `src/pages-sub/player/index.vue:498-534`

依赖：Task 4（download 返回 `reason='用户已取消'`）。

- [ ] **Step 1: `CacheItem.onResume` 改 reason 守卫 + toast 时序**

把 `onResume` 函数（line 119-138）从：

```ts
async function onResume() {
  if (props.entry.status === 'downloading') {
    cancel(props.entry.siteId, props.entry.videoId, props.entry.key)
  }
  uni.showToast({ title: '继续下载中...', icon: 'none' })
  const r = await download({
    siteId: props.entry.siteId,
    videoId: props.entry.videoId,
    videoName: props.entry.videoName,
    epIndex: props.entry.epIndex,
    epName: props.entry.epName,
    playFlag: props.entry.playFlag,
    playUrl: props.entry.playUrl,
    epKey: props.entry.key,
    pic: props.entry.pic,
  })
  if (!r.ok) {
    uni.showToast({ title: r.reason, icon: 'none' })
  }
}
```

改成（toast 移到 download 成功后 + reason 守卫）：

```ts
async function onResume() {
  if (props.entry.status === 'downloading') {
    cancel(props.entry.siteId, props.entry.videoId, props.entry.key)
  }
  const r = await download({
    siteId: props.entry.siteId,
    videoId: props.entry.videoId,
    videoName: props.entry.videoName,
    epIndex: props.entry.epIndex,
    epName: props.entry.epName,
    playFlag: props.entry.playFlag,
    playUrl: props.entry.playUrl,
    epKey: props.entry.key,
    pic: props.entry.pic,
  })
  if (r.ok) {
    uni.showToast({ title: '继续下载中...', icon: 'none' })
  }
  else if (r.reason !== '用户已取消') {
    // scope A 取消（reason='用户已取消'）不 toast——用户主动操作，提示多余
    uni.showToast({ title: r.reason, icon: 'none' })
  }
}
```

> **时序修正原因**：原代码 download 前 toast"继续下载中..."，scope A 弹窗取消后会留下误导 toast（用户看到"继续下载中"但实际没下载）。移到 `r.ok` 后避免误导。

- [ ] **Step 2: `player.onCacheCurrent` 加 reason 守卫**

把 `onCacheCurrent` 的结果处理（line 528-533）从：

```ts
  if (result.ok) {
    uni.showToast({ title: '已加入下载', icon: 'success' })
  }
  else {
    uni.showToast({ title: result.reason, icon: 'none' })
  }
```

改成：

```ts
  if (result.ok) {
    uni.showToast({ title: '已加入下载', icon: 'success' })
  }
  else if (result.reason !== '用户已取消') {
    // scope A 取消不 toast——用户主动操作
    uni.showToast({ title: result.reason, icon: 'none' })
  }
```

- [ ] **Step 3: lint 检查**

Run: `pnpm lint -- src/pages-sub/my-video-cache/components/CacheItem.vue src/pages-sub/player/index.vue`
Expected: 无 error。

---

## Task 8: 集成验证（手动清单）

**Files:** 无代码改动，纯验证。

依赖：Task 1-7 全部完成。

- [ ] **Step 1: 跑全部单测**

Run: `pnpm test:run`
Expected: 全 PASS（network + resume-cached-bytes + cover）。

- [ ] **Step 2: lint 全量**

Run: `pnpm lint`
Expected: 无新增 error。

- [ ] **Step 3: H5 dev 启动确认无编译错误**

Run: `pnpm dev`
Expected: 启动成功，无 `network.ts` / `useVideoCache` / `App.vue` 相关编译报错。

> H5 端不验证功能（缓存仅 APP 支持），只确认编译通过 + 开关在 H5 隐藏（`#ifdef APP-PLUS` 生效）。

- [ ] **Step 4: 真机/模拟器手动验证清单**

按 spec 验证清单逐项验证（APP 端）：

| # | 场景 | 预期 |
|---|---|---|
| 1 | 首次安装，进"我的"→"数据" | "仅 WiFi 下载"开关显示，默认 ON |
| 2 | WiFi 下点缓存（开关 ON） | 不弹窗，正常下载 |
| 3 | 4G 下点缓存（开关 ON） | 弹窗"当前使用移动网络"，确认=继续下，取消=不下且不 toast |
| 4 | 4G 下点缓存（开关 OFF） | 不弹窗，直接下载 |
| 5 | WiFi 下载中切 4G（开关 ON） | queue pause + entry 改 partial（CacheItem 显示"不完整"）+ toast"已切换到移动网络，下载已暂停" |
| 6 | **竞态回归**：场景 5 后点该 entry"继续" | 下载能真正跑起来（不卡死）——验证 `download()` 入口 `resume()` 生效 |
| 7 | **空 queue 误伤回归**：没下载时 WiFi→4G 切换 | 不 pause queue；随后点下载能正常跑 |
| 8 | 4G 确认下载后切 WiFi | 不 pause、不自动 resume |
| 9 | 4G 下载中切 3G（开关 ON） | 不触发 pause（移动网络间切换） |
| 10 | ethernet 网络 | 当 WiFi 处理（不弹窗、不 pause） |
| 11 | unknown 网络 | 当移动网络处理（弹窗） |
| 12 | 关掉开关后 4G 下点缓存 | 不再弹窗 |
| 13 | 重启 APP | 开关状态保持（persist） |
| 14 | 被 wifi pause 的 entry，点"继续" | WiFi 下直接续 / 移动网络下弹窗 |

- [ ] **Step 5: 提交检查点（不 commit）**

所有验证通过后，**不执行 git commit**。把改动汇总告知用户，由用户统一组织提交（用户偏好）。

---

## Self-Review

**1. Spec coverage：**
- ✅ scope A（下载前弹窗）→ Task 4 Step 2
- ✅ scope B（下载中 pause）→ Task 4 Step 3 + Task 5
- ✅ 网络分类（wifi/ethernet 非计费）→ Task 1
- ✅ 开关默认 ON + persist → Task 2
- ✅ interruptReason='wifi' 类型 → Task 3
- ✅ `download()` 入口 resume（竞态修复）→ Task 4 Step 2
- ✅ pauseAllForWifi 守卫（空 queue 误伤修复）→ Task 4 Step 3
- ✅ App.vue 静态 import + `#ifdef APP-PLUS` → Task 5
- ✅ 开关 UI（数据 section）→ Task 6
- ✅ 调用方 reason 守卫 → Task 7（CacheItem + player，query_graph 确认仅此 2 处）
- ✅ network.ts 单测 → Task 1
- ✅ 手动验证清单（含竞态回归）→ Task 8

**2. Placeholder scan：** 无 TBD/TODO，每个代码步骤完整。

**3. Type consistency：**
- `pauseAllForWifi()` 在 Task 4 定义 + 导出，Task 5 调用——签名一致（无参，void）
- `wifiOnlyDownload` 在 Task 2 定义，Task 4/5/6 读，Task 6 v-model 写——名称一致
- `interruptReason='wifi'` Task 3 定义类型，Task 4 Step 3 赋值——一致
- `isMetered`/`isNonMetered`/`getCurrentNetworkType` Task 1 定义，Task 4/5 import——一致
- `reason='用户已取消'` Task 4 Step 2 返回，Task 7 守卫判断——字符串精确匹配

---

## 备注

- **不 commit**：每个 task 末尾无 `git commit` 步骤（用户偏好统一提交）
- **不做 type-check**：验证用 lint + test + 真机（用户偏好，收尾再 type-check）
- **批量场景（resumeShow）不在本计划**：resumeShow 当前 0 调用方，scope A 批量弹窗问题待 backlog §3 多集批量下载时统一处理
- **scope C（切回 WiFi 自动续）不在本计划**：YAGNI，用户手动续下
