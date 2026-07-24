# APP 版本更新功能实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 Android APP 增加"启动检查 + 手动检查 + WGT 热更新 + APK 整包兜底 + 强制更新 + 24h 节流"的完整版本更新闭环。

**Architecture:** 5 层——触发层（App.vue onLaunch + 我的页按钮）→ 协调层（`useAppUpdate()` 单例 composable）→ UI 层（`AppUpdateModal` 自定义弹窗）→ 适配层（`utils/upgrade-center/` 薄封装）→ 后端（HBuilderX uni-upgrade-center 云函数，需求方部署）。

**Tech Stack:** uni-app (Vue 3 + Vite)、wot-design-uni、TypeScript、`plus.runtime` / `plus.downloader`（5+ API）、uniCloud。

**关联 spec:** `docs/superpowers/specs/2026-07-24-app-update-design.md`

---

## 适配说明（重要）

1. **本项目无测试运行器**（CLAUDE.md 明确"项目未配置测试运行器，暂无测试"）。本 plan 不走传统 TDD，验证手段：
   - 纯逻辑 → `node -e` 内联脚本验证
   - 涉及 `plus` / `uni` API → 真机 console 日志（`[app-update]` 前缀，spec §11）+ 验收清单（spec §12）
2. **自动导入**：项目配了 `unplugin-auto-import`（CLAUDE.md），`ref` / `computed` / `watch` / `onMounted` / `onLoad` / `onShow` 等**不用手动 import**；`src/composables/` / `src/stores/` / `src/utils/` 下的导出也自动导入。**类型**（如 `UpdateInfo`）和**第三方**（如 wot-design-uni 组件，走 easycom）按需 import。
3. **代码用户自己写**（用户偏好）：本 plan 含完整参考代码，实现时可照写或自行调整。
4. **commit message 用中文**（用户偏好）。
5. **实现期间不做 `pnpm type-check`**（用户偏好，噪音大），收尾（Task 6）统一跑。

---

## 文件结构

```
Create:
  src/utils/upgrade-center/types.ts        类型定义（UpdateInfo / StoreType / CheckResult）
  src/utils/upgrade-center/index.ts        API 薄封装（getCurrentVersion / checkVersion / downloadPackage / installPackage）
  src/composables/useAppUpdate.ts          协调层（模块级单例 state + checkOnLaunch / checkManually / startDownload / dismiss）
  src/components/AppUpdateModal.vue        自定义弹窗（WotDesign 风格）

Modify:
  src/App.vue                              onLaunch 加 checkOnLaunch（#ifdef APP-PLUS）
  src/layouts/tabbar.vue                   <wd-config-provider> 内挂 <AppUpdateModal>
  src/pages/my/index.vue                   版本号 section（line 182-187）改为动态 + 可点触发检查
```

---

## Task 1: 类型定义 `types.ts`

**Files:**
- Create: `src/utils/upgrade-center/types.ts`

- [ ] **Step 1: 写类型定义**

```ts
// src/utils/upgrade-center/types.ts

/** 更新包类型：WGT 热更新 or APK 整包 */
export type StoreType = 'WGT' | 'APK'

/** uni-upgrade-center 返回的版本信息（已做字段映射） */
export interface UpdateInfo {
  /** 新版本号，如 '0.2.0' */
  version: string
  /** 新版本 code（数字） */
  versionCode: number
  /** WGT 热更新 or APK 整包 */
  storeType: StoreType
  /** 下载地址 */
  downloadUrl: string
  /** 更新日志（多行文本，可选） */
  updateLog?: string
  /** 是否强制更新 */
  isForce: boolean
  /** 包大小（字节，用于显示，可选） */
  packageSize?: number
}

/** 检查结果 */
export type CheckResult =
  | { hasUpdate: false }
  | { hasUpdate: true, info: UpdateInfo }
```

- [ ] **Step 2: 验证类型无语法错误**

```bash
node -e "const t = require('./src/utils/upgrade-center/types.ts'); console.log('ok')" 2>/dev/null || echo "types.ts 是纯类型文件，无运行时导出，TS 编译期检查即可"
```

期望：输出提示语（纯类型文件无法 node 运行，靠 TS 编译期检查，收尾 Task 6 跑 type-check 覆盖）。

- [ ] **Step 3: Commit**

```bash
git add src/utils/upgrade-center/types.ts
git commit -m "feat(app-update): 新增版本更新类型定义"
```

---

## Task 2: API 薄封装 `utils/upgrade-center/index.ts`

封装 4 个函数：`getCurrentVersion` / `checkVersion` / `downloadPackage` / `installPackage`。纯逻辑 + `plus` / `uniCloud` API，**无 Vue 依赖**。

**Files:**
- Create: `src/utils/upgrade-center/index.ts`

**前置依赖：** uni-upgrade-center 云函数已部署（spec §9），`manifest.json` 已关联 uniCloud 空间。

### Step 1: 文件骨架 + 平台判断 helper

- [ ] **写文件骨架**

```ts
// src/utils/upgrade-center/index.ts
import type { UpdateInfo, StoreType, CheckResult } from './types'

/**
 * 判断当前是否 APP-PLUS 环境（plus.runtime 可用）。
 * 条件编译：H5 构建时 #ifdef APP-PLUS 块被删除，函数编译后恒返回 false。
 */
function isApp(): boolean {
  // #ifdef APP-PLUS
  return typeof plus !== 'undefined' && !!plus.runtime
  // #endif
  // #ifndef APP-PLUS
  return false
  // #endif
}

export { getCurrentVersion, checkVersion, downloadPackage, installPackage, isApp }
```

（后续 step 逐步把 4 个函数实现填到 `export` 之前。）

### Step 2: `getCurrentVersion()`

- [ ] **实现 getCurrentVersion**

```ts
/**
 * 读当前 APP 版本。H5 环境返回 manifest 的 versionName 兜底。
 * @returns { version: '0.1.0', versionCode: '1' }
 */
function getCurrentVersion(): Promise<{ version: string, versionCode: string }> {
  return new Promise((resolve) => {
    if (!isApp()) {
      // H5 兜底：读不到 plus，返回占位（H5 无更新功能）
      resolve({ version: '0.0.0', versionCode: '0' })
      return
    }
    // #ifdef APP-PLUS
    plus.runtime.getProperty(plus.runtime.appid, (info) => {
      resolve({
        version: info.version || '0.0.0',
        versionCode: String(info.versionCode || '0'),
      })
    })
    // #endif
  })
}
```

### Step 3: `checkVersion()`

调 uni-upgrade-center 云函数。**注意字段映射**：云函数返回字段名（如 `note` / `type` / `url`）与 `UpdateInfo`（`updateLog` / `storeType` / `downloadUrl`）不一致，此处统一映射。

- [ ] **实现 checkVersion**

```ts
/**
 * 调 uni-upgrade-center 云函数查版本。
 * @returns UpdateInfo（有更新）或 null（无更新 / 出错）
 *
 * 字段映射基于 uni-upgrade-center opendb-app-versions schema。
 * 若实际返回字段不一致，联调时调整下方 mapResult()。
 */
function checkVersion(): Promise<UpdateInfo | null> {
  return new Promise(async (resolve) => {
    if (!isApp()) {
      console.log('[app-update] checkVersion: 非 APP 环境，跳过')
      resolve(null)
      return
    }
    try {
      // #ifdef APP-PLUS
      const { version, versionCode } = await getCurrentVersion()
      console.log('[app-update] checkVersion: current=' + version)

      // @ts-expect-error uniCloud 由 uni-app 框架注入
      const res = await uniCloud.callFunction({
        name: 'uni-upgrade-center',
        data: {
          appid: plus.runtime.appid,
          appVersion: version,
          platform: 'android',
        },
      })

      const result = res?.result
      // 无更新：result 为空 / code 非 0 / data 为空
      if (!result || result.code !== 0 || !result.data) {
        console.log('[app-update] no update, skip')
        resolve(null)
        return
      }

      const info = mapResult(result.data, versionCode)
      console.log('[app-update] server returned:', JSON.stringify({
        version: info.version,
        storeType: info.storeType,
        isForce: info.isForce,
      }))
      resolve(info)
      // #endif
    }
    catch (e) {
      console.warn('[app-update] checkVersion error:', e)
      resolve(null)
    }
  })
}

/**
 * 把 uni-upgrade-center 返回字段映射为 UpdateInfo。
 * 兼容多种字段命名（note/description、type/storeType、url/packageUrl）。
 */
function mapResult(data: any, _currentVersionCode: string): UpdateInfo {
  const rawType = String(data.type || data.storeType || '').toUpperCase()
  return {
    version: String(data.version || ''),
    versionCode: Number(data.versionCode || 0),
    // 云端 type 字段可能是 'wgt' / 'apk' / 'WGT' / 'APK'
    storeType: rawType.includes('WGT') ? 'WGT' : 'APK',
    downloadUrl: String(data.url || data.packageUrl || data.store_url || ''),
    updateLog: data.note || data.description || data.updateLog || '',
    // isForce 字段名可能是 is_force / force / isForce
    isForce: Boolean(data.is_force ?? data.force ?? data.isForce ?? false),
    packageSize: data.size ? Number(data.size) : undefined,
  }
}
```

- [ ] **验证字段映射逻辑（node 内联脚本）**

```bash
node -e "
const map = (data) => ({
  version: String(data.version || ''),
  storeType: String(data.type || '').toUpperCase().includes('WGT') ? 'WGT' : 'APK',
  isForce: Boolean(data.is_force ?? data.force ?? data.isForce ?? false),
});
console.log(map({ version: '0.2.0', type: 'wgt', is_force: true }));
console.log(map({ version: '0.3.0', type: 'APK' }));
console.log(map({ version: '0.4.0', storeType: 'WGT', force: 1 }));
"
```

期望输出：
```
{ version: '0.2.0', storeType: 'WGT', isForce: true }
{ version: '0.3.0', storeType: 'APK', isForce: false }
{ version: '0.4.0', storeType: 'WGT', isForce: true }
```

### Step 4: `downloadPackage()`

`plus.downloader.createDownload` 实现，带进度回调 + 60 秒无进度 watchdog。

- [ ] **实现 downloadPackage**

```ts
/**
 * 下载更新包。
 * @param info UpdateInfo
 * @param onProgress 进度回调 0-100
 * @returns 本地文件路径
 */
function downloadPackage(
  info: UpdateInfo,
  onProgress: (progress: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!isApp()) {
      reject(new Error('非 APP 环境，不支持下载'))
      return
    }
    // #ifdef APP-PLUS
    console.log('[app-update] download start:', info.downloadUrl)

    // 下载目录：_doc/update/（APP 沙盒，可写）
    const filename = `_doc/update/${info.version}.${info.storeType === 'WGT' ? 'wgt' : 'apk'}`
    let lastProgressTime = Date.now()

    // @ts-expect-error plus 由 5+ 框架注入
    const task = plus.downloader.createDownload(info.downloadUrl, { filename }, (download, status) => {
      clearInterval(watchdog)
      if (status === 200) {
        console.log('[app-update] download complete:', download.filename)
        resolve(download.filename)
      }
      else {
        console.warn('[app-update] download failed, status=' + status)
        reject(new Error(`下载失败 (status=${status})`))
      }
    })

    // 进度回调
    task.addEventListener('statechanged', (download: any) => {
      if (download.downloadedSize > 0 && download.totalSize > 0) {
        const p = Math.round((download.downloadedSize / download.totalSize) * 100)
        if (p % 10 === 0) console.log('[app-update] download:', `${p}%`)
        onProgress(p)
        lastProgressTime = Date.now()
      }
    })

    // 60 秒无进度 watchdog：网络假死 → abort
    const watchdog = setInterval(() => {
      if (Date.now() - lastProgressTime > 60000) {
        console.warn('[app-update] download watchdog: 60s no progress, abort')
        clearInterval(watchdog)
        try { task.abort() }
        catch {}
        reject(new Error('下载超时（60 秒无进度）'))
      }
    }, 5000)

    task.start()
    // #endif
  })
}
```

### Step 5: `installPackage()`

WGT → `plus.runtime.install` + `restart`；APK → `plus.runtime.install`（自动调系统安装器）。

- [ ] **实现 installPackage**

```ts
/**
 * 安装更新包。
 * - WGT：静默安装 + 重启 APP
 * - APK：调起系统安装器（用户手动点"安装"）
 */
function installPackage(localPath: string, storeType: StoreType): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!isApp()) {
      reject(new Error('非 APP 环境，不支持安装'))
      return
    }
    // #ifdef APP-PLUS
    console.log('[app-update] install:', localPath, 'type=' + storeType)

    plus.runtime.install(
      localPath,
      { force: false },
      () => {
        if (storeType === 'WGT') {
          console.log('[app-update] install WGT success, restarting')
          plus.runtime.restart()
          // restart 后进程重启，resolve 实际执行不到，写上保险
          resolve()
        }
        else {
          // APK：系统安装器已调起，成功 callback 仅表示"已引导"
          console.log('[app-update] APK installer launched')
          resolve()
        }
      },
      (err) => {
        console.warn('[app-update] install error:', err)
        reject(new Error(`安装失败：${err.message || '未知错误'}`))
      },
    )
    // #endif
  })
}
```

### Step 6: Commit

- [ ] **提交 Task 2**

```bash
git add src/utils/upgrade-center/index.ts
git commit -m "feat(app-update): 新增 uni-upgrade-center API 薄封装（版本检查/下载/安装）"
```

---

## Task 3: 协调层 `composables/useAppUpdate.ts`

**模块级单例 state**（所有调用方共享同一份响应式状态，与项目 `useSiteHealth()` 模式一致）。

**Files:**
- Create: `src/composables/useAppUpdate.ts`

### Step 1: state + helper 定义

- [ ] **写 state 与节流 helper**

```ts
// src/composables/useAppUpdate.ts
import type { UpdateInfo } from '@/utils/upgrade-center/types'
import { checkVersion, downloadPackage, getCurrentVersion, installPackage } from '@/utils/upgrade-center'

// ─── 模块级单例 state（所有调用方共享） ───
const currentVersion = ref('')
const isChecking = ref(false)
const isDownloading = ref(false)
const progress = ref(0)
const updateInfo = ref<UpdateInfo | null>(null)
const modalVisible = ref(false)
const error = ref<string | null>(null)
const retryCount = ref(0)

// ─── 节流 helper（spec §6 节流策略） ───
const THROTTLE_HOURS = 24

function getThrottleKey(version: string): string {
  return `app_update_last_prompt_${version}`
}

/** 同版本 24h 内是否已弹过（isForce 与手动检查不受此限） */
function shouldThrottle(version: string): boolean {
  const last = uni.getStorageSync(getThrottleKey(version))
  if (!last) return false
  const elapsed = Date.now() - Number(last)
  return elapsed < THROTTLE_HOURS * 60 * 60 * 1000
}

/** 记录"已弹过此版本"（用户点暂不/立即更新都写） */
function markPrompted(version: string): void {
  uni.setStorageSync(getThrottleKey(version), Date.now())
}

// methods 见 Step 2-5
```

### Step 2: `checkOnLaunch()`（启动检查，带节流，失败静默）

- [ ] **实现 checkOnLaunch**

```ts
/** 启动检查：带 24h 节流，失败静默（绝不阻塞 APP 启动） */
async function checkOnLaunch(): Promise<void> {
  try {
    const { version } = await getCurrentVersion()
    currentVersion.value = version

    const info = await checkVersion()
    if (!info) return

    // 强制更新不节流；可选更新 24h 内已弹过则跳过
    if (!info.isForce && shouldThrottle(info.version)) {
      console.log(`[app-update] throttled, last prompt < 24h, skip v${info.version}`)
      return
    }

    updateInfo.value = info
    error.value = null
    retryCount.value = 0
    modalVisible.value = true
    console.log(`[app-update] show modal: v${info.version} (${info.storeType}, force=${info.isForce})`)
  }
  catch (e) {
    // 启动检查失败绝不阻塞 APP
    console.warn('[app-update] launch check failed:', e)
  }
}
```

### Step 3: `checkManually()`（手动检查，不节流，失败 toast）

- [ ] **实现 checkManually**

```ts
/** 手动检查：不节流，失败 toast。用户主动行为必须响应。 */
async function checkManually(): Promise<void> {
  if (isChecking.value) return
  isChecking.value = true
  try {
    const { version } = await getCurrentVersion()
    currentVersion.value = version

    const info = await checkVersion()
    if (!info) {
      uni.showToast({ title: '已是最新版本', icon: 'none' })
      return
    }

    updateInfo.value = info
    error.value = null
    retryCount.value = 0
    modalVisible.value = true
    console.log(`[app-update] manual show modal: v${info.version}`)
  }
  catch (e) {
    console.warn('[app-update] manual check failed:', e)
    uni.showToast({ title: '检查失败，请检查网络', icon: 'none' })
  }
  finally {
    isChecking.value = false
  }
}
```

### Step 4: `startDownload()` + `dismiss()`

- [ ] **实现 startDownload + dismiss**

```ts
/** 下载 + 安装 + 重启。isForce 时弹窗不可关。 */
async function startDownload(): Promise<void> {
  if (!updateInfo.value || isDownloading.value) return
  const info = updateInfo.value

  isDownloading.value = true
  progress.value = 0
  error.value = null

  try {
    const localPath = await downloadPackage(info, (p) => {
      progress.value = p
    })
    await installPackage(localPath, info.storeType)
    // WGT 安装后会 restart，走到这里只有 APK（已调系统安装器）
    // 标记已弹过（WGT 重启后 state 重置，无影响；APK 装完用户手动重开）
    markPrompted(info.version)
    modalVisible.value = false
  }
  catch (e: any) {
    console.warn('[app-update] download/install failed:', e)
    retryCount.value += 1
    error.value = e?.message || '下载失败，请重试'
    // 失败后留在弹窗内，显示"重试"按钮（AppUpdateModal 根据 error 判断）
  }
  finally {
    isDownloading.value = false
  }
}

/** 关弹窗。isForce 时无效（强制更新不能关）。 */
function dismiss(): void {
  if (updateInfo.value?.isForce) {
    console.log('[app-update] dismiss blocked: isForce')
    return
  }
  // 可选更新关弹窗 = 用户选"暂不更新"，记节流
  if (updateInfo.value) {
    markPrompted(updateInfo.value.version)
  }
  modalVisible.value = false
}
```

### Step 5: 导出

- [ ] **导出单例 composable**

```ts
export function useAppUpdate() {
  return {
    // state（ref 本身是模块级单例，解构不丢失响应性）
    currentVersion,
    isChecking,
    isDownloading,
    progress,
    updateInfo,
    modalVisible,
    error,
    retryCount,
    // methods
    checkOnLaunch,
    checkManually,
    startDownload,
    dismiss,
  }
}
```

### Step 6: 验证节流逻辑（node 内联脚本）

- [ ] **node 验证 shouldThrottle 时间判断**

```bash
node -e "
const THROTTLE_HOURS = 24;
const shouldThrottle = (lastMs) => {
  if (!lastMs) return false;
  return (Date.now() - Number(lastMs)) < THROTTLE_HOURS * 60 * 60 * 1000;
};
const h = 60*60*1000;
console.log('1h 前:', shouldThrottle(Date.now() - 1*h));       // true
console.log('25h 前:', shouldThrottle(Date.now() - 25*h));     // false
console.log('无记录:', shouldThrottle(0));                      // false
console.log('精确 24h:', shouldThrottle(Date.now() - 24*h));   // false（边界，刚好到点）
"
```

期望输出：
```
1h 前: true
25h 前: false
无记录: false
精确 24h: false
```

### Step 7: Commit

- [ ] **提交 Task 3**

```bash
git add src/composables/useAppUpdate.ts
git commit -m "feat(app-update): 新增 useAppUpdate 协调层（单例状态+检查+下载+节流）"
```

---

## Task 4: 弹窗组件 `components/AppUpdateModal.vue`

**Files:**
- Create: `src/components/AppUpdateModal.vue`

WotDesign 风格弹窗。用 `wd-popup`（底部弹出）+ `wd-progress`（进度条）+ `wd-button`。

### Step 1: 写组件

- [ ] **写 AppUpdateModal.vue**

```vue
<!-- src/components/AppUpdateModal.vue -->
<script setup lang="ts">
import type { UpdateInfo } from '@/utils/upgrade-center/types'

const props = defineProps<{
  visible: boolean
  updateInfo: UpdateInfo | null
  isForce: boolean
}>()

const emit = defineEmits<{
  'update:visible': [value: boolean]
}>()

// 从单例 composable 拿下载状态（弹窗内需要进度/错误/重试）
const { isDownloading, progress, error, retryCount, startDownload, dismiss }
  = useAppUpdate()

// 双向绑定 visible
const innerVisible = computed({
  get: () => props.visible,
  set: (v: boolean) => emit('update:visible', v),
})

// 关闭只通过"暂不更新"按钮 → dismiss（内部判断 isForce 拦截 + 记节流）
// wd-popup 已禁用遮罩 + 图标关闭，无其他关闭路径，markPrompted 不会漏调

// 点"立即更新" / "重试"
function handleConfirm() {
  startDownload()
}

// 强制更新 + 失败 3 次：显示"跳过本次"（spec §8 ④）
const showForceSkip = computed(
  () => props.isForce && retryCount.value >= 3 && !isDownloading.value,
)
function handleForceSkip() {
  // 仅本次跳过，下次启动仍弹（retryCount 不持久化，重启归零）
  innerVisible.value = false
}

// 包大小显示
const sizeText = computed(() => {
  const size = props.updateInfo?.packageSize
  if (!size) return ''
  const mb = size / 1024 / 1024
  return mb >= 1 ? `约 ${mb.toFixed(1)} MB` : `约 ${Math.round(size / 1024)} KB`
})
</script>

<template>
  <!-- 关闭策略：禁用遮罩点击 + 关闭图标，关闭只走"暂不更新"按钮（→ dismiss）。
       这样 markPrompted 不会漏调，节流可靠。isForce 时按钮不渲染 → 无法关闭。 -->
  <wd-popup
    v-model="innerVisible"
    position="bottom"
    :close-on-click-modal="false"
    :close-on-click-close-icon="false"
  >
    <view class="update-modal">
      <!-- 顶部图标 -->
      <view class="update-icon">
        <wd-icon name="upload" size="40px" color="var(--zy-accent)" />
      </view>

      <!-- 版本号 -->
      <text class="update-title">
        发现新版本 v{{ updateInfo?.version || '' }}
      </text>

      <!-- 更新日志 -->
      <scroll-view v-if="updateInfo?.updateLog" scroll-y class="update-log">
        <text class="update-log-text">{{ updateInfo.updateLog }}</text>
      </scroll-view>

      <!-- 包大小 -->
      <text v-if="sizeText" class="update-size">{{ sizeText }}</text>

      <!-- 下载进度 -->
      <view v-if="isDownloading" class="update-progress">
        <wd-progress :percentage="progress" color="var(--zy-accent)" />
        <text class="update-progress-text">{{ progress }}%</text>
      </view>

      <!-- 错误提示 -->
      <view v-if="error && !isDownloading" class="update-error">
        <text class="update-error-text">{{ error }}</text>
      </view>

      <!-- 按钮区 -->
      <view class="update-actions">
        <!-- 下载中：禁用按钮 -->
        <wd-button
          v-if="isDownloading"
          block
          disabled
          loading
        >
          下载中...
        </wd-button>

        <!-- 失败：重试 -->
        <wd-button
          v-else-if="error"
          block
          type="primary"
          @click="handleConfirm"
        >
          重试
        </wd-button>

        <!-- 正常：立即更新（+ 暂不更新） -->
        <template v-else>
          <wd-button
            v-if="!isForce"
            block
            plain
            @click="dismiss"
          >
            暂不更新
          </wd-button>
          <wd-button
            block
            type="primary"
            @click="handleConfirm"
          >
            立即更新
          </wd-button>
        </template>
      </view>

      <!-- 强制更新 + 失败 3 次：跳过本次 -->
      <view v-if="showForceSkip" class="update-skip" @tap="handleForceSkip">
        <text class="update-skip-text">跳过本次（仅本次）</text>
      </view>
    </view>
  </wd-popup>
</template>

<style lang="scss" scoped>
.update-modal {
  padding: 24px 20px calc(24px + env(safe-area-inset-bottom));
  text-align: center;
}
.update-icon {
  margin-bottom: 12px;
}
.update-title {
  display: block;
  font-size: 18px;
  font-weight: 600;
  color: var(--zy-text);
  margin-bottom: 16px;
}
.update-log {
  max-height: 200px;
  margin-bottom: 12px;
  text-align: left;
}
.update-log-text {
  font-size: 14px;
  color: var(--zy-text-secondary);
  line-height: 1.6;
  white-space: pre-wrap;
}
.update-size {
  display: block;
  font-size: 13px;
  color: var(--zy-text-dim);
  margin-bottom: 12px;
}
.update-progress {
  margin-bottom: 16px;
}
.update-progress-text {
  display: block;
  font-size: 12px;
  color: var(--zy-text-dim);
  margin-top: 4px;
}
.update-error {
  margin-bottom: 16px;
}
.update-error-text {
  font-size: 13px;
  color: #e6482e;
}
.update-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.update-skip {
  margin-top: 16px;
}
.update-skip-text {
  font-size: 12px;
  color: var(--zy-text-dim);
  text-decoration: underline;
}
</style>
```

### Step 2: Commit

- [ ] **提交 Task 4**

```bash
git add src/components/AppUpdateModal.vue
git commit -m "feat(app-update): 新增 AppUpdateModal 自定义弹窗组件"
```

---

## Task 5: 接线（App.vue + tabbar.vue + my/index.vue）

3 个文件改动，一次提交。

**Files:**
- Modify: `src/App.vue`（`onLaunch` 加 `checkOnLaunch`）
- Modify: `src/layouts/tabbar.vue`（挂 `<AppUpdateModal>`）
- Modify: `src/pages/my/index.vue`（版本号 section 改造，line 182-187）

### Step 1: App.vue onLaunch 接入

- [ ] **改 App.vue onLaunch**

在现有 `onLaunch` 内追加（现有 `syncNativeTabBarStyle()` / `reconcileVideoCacheOnBoot()` 等不动）：

```ts
// src/App.vue onLaunch 内，末尾追加：
// #ifdef APP-PLUS
// 启动检查更新（失败静默，绝不阻塞启动）
useAppUpdate().checkOnLaunch().catch((e) => console.warn('[app-update] launch check failed:', e))
// #endif
```

**完整 onLaunch 参考结构（确认插入位置）：**

```ts
onLaunch(() => {
  syncNativeTabBarStyle()
  reconcileVideoCacheOnBoot().catch((e) => console.warn('[video-cache] reconcile failed:', e))

  const siteStore = useSiteStore()
  const healthStore = useSiteHealthStore()
  healthStore.results = pruneOrphans(healthStore.results, siteStore.sites.map(s => s.id))
  useSiteHealth().checkAllInBackground().catch((e) => console.warn('[site-health] launch check failed:', e))

  // #ifdef APP-PLUS
  useAppUpdate().checkOnLaunch().catch((e) => console.warn('[app-update] launch check failed:', e))
  // #endif
})
```

### Step 2: tabbar.vue 挂弹窗

- [ ] **改 tabbar.vue**

`<script setup>` 内解构单例 state：

```ts
// src/layouts/tabbar.vue <script setup> 内追加：
// #ifdef APP-PLUS
const { modalVisible, updateInfo } = useAppUpdate()
// #endif
```

`<template>` 的 `<wd-config-provider>` 内部、`<wd-tabbar>` 之后追加弹窗：

```html
<wd-config-provider :theme-vars="themeVars">
  <slot />
  <MiniPlayer v-if="isMusicEnabled" />
  <wd-tabbar ...>...</wd-tabbar>
  <!-- #ifdef APP-PLUS -->
  <AppUpdateModal
    v-model:visible="modalVisible"
    :update-info="updateInfo"
    :is-force="updateInfo?.isForce ?? false"
  />
  <!-- #endif -->
</wd-config-provider>
```

（`AppUpdateModal` 走 `src/components/` easycom 自动注册，不用 import。）

### Step 3: my/index.vue 版本号 section 改造

把现有 line 182-187 的静态版本号 section 替换为动态可点版本。

- [ ] **改 my/index.vue**

`<script setup>` 内解构：

```ts
// src/pages/my/index.vue <script setup> 内追加：
// #ifdef APP-PLUS
const { currentVersion, isChecking, checkManually } = useAppUpdate()
// #endif
// #ifndef APP-PLUS
// H5 兜底：显示静态版本号
const currentVersion = ref('0.1.0')
// #endif
```

替换 line 182-187 原静态 section：

```html
<!-- 原代码（删除）：
<view class="section">
  <view class="setting-row">
    <text class="setting-label">版本</text>
    <text class="setting-val-dim">0.1.0</text>
  </view>
</view>
-->

<!-- 替换为： -->
<view class="section">
  <!-- #ifdef APP-PLUS -->
  <view class="setting-row" @tap="checkManually">
    <view class="setting-label-with-icon">
      <wd-icon name="refresh" size="20px" color="var(--zy-accent)" />
      <text class="setting-label">检查更新</text>
    </view>
    <view class="setting-value">
      <text class="setting-val-dim">v{{ currentVersion }}</text>
      <wd-icon
        :name="isChecking ? 'loading' : 'arrow-right'"
        size="14px"
        color="var(--zy-text-dim)"
      />
    </view>
  </view>
  <!-- #endif -->
  <!-- #ifndef APP-PLUS -->
  <view class="setting-row">
    <text class="setting-label">版本</text>
    <text class="setting-val-dim">v{{ currentVersion }}</text>
  </view>
  <!-- #endif -->
</view>
```

（`isChecking` 仅 APP-PLUS 环境存在；H5 分支不用它，template 的 `#ifndef APP-PLUS` 块也不引用它。）

### Step 4: Commit

- [ ] **提交 Task 5**

```bash
git add src/App.vue src/layouts/tabbar.vue src/pages/my/index.vue
git commit -m "feat(app-update): 接入启动检查+弹窗挂载+我的页手动检查入口"
```

---

## Task 6: 真机验收 + 收尾

**无新文件**。按 spec §12 五组清单真机验证，最后跑 type-check + lint。

### Step 1: 真机验收 A 组（基础功能）

需要先在 uniCloud 后台部署 uni-upgrade-center 并发布一条测试版本记录（spec §9）。

- [ ] **A1. 启动（无新版本）→ 不弹窗，console `[app-update] no update, skip`**
- [ ] **A2. 启动（有 WGT 新版本）→ 弹窗显示新版本号 + 更新日志**
- [ ] **A3. 启动（有 APK 新版本）→ 弹窗显示**
- [ ] **A4. 「我的」页点"检查更新" row → loading → 弹窗 / `toast('已是最新版本')`**

### Step 2: 真机验收 B 组（下载安装）

- [ ] **B1. WGT 更新 → 进度条 0-100% → 自动重启 → 新版本生效**
  - 验证新版本生效：console 看 `[app-update] check onLaunch: current=` 后版本号变了；或新功能可见
- [ ] **B2. APK 更新 → 下载完弹系统安装器 → 装完新版本生效**
- [ ] **B3. 下载中断网 → 弹窗显示"重试" → 重试能从头下**
- [ ] **B4. 下载卡住 60 秒无进度 → watchdog 触发 → 标记失败 → 显示"重试"**
  - 验证方法：下载开始后断网，观察 console `[app-update] download watchdog: 60s no progress, abort`

### Step 3: 真机验收 C 组（节流 & 强制）

- [ ] **C1. 可选更新弹过后 1h 再启动 → 不弹（节流生效）**
  - 验证：console `[app-update] throttled, last prompt < 24h, skip v...`
- [ ] **C2. 可选更新弹过后 25h 再启动 → 重新弹**
  - 加速测试：可在 APP 设置里清缓存重置 localStorage，或手动改 `uni.setStorageSync('app_update_last_prompt_X', Date.now() - 25*60*60*1000)`
- [ ] **C3. 强制更新版本 → 弹窗无"暂不更新"按钮；按返回键退出 APP 后重进，仍弹强制更新弹窗**
- [ ] **C4. 强制更新下载失败 3 次 → 出现"跳过本次（仅本次）"链接**
  - 加速：断网连点 3 次"重试"

### Step 4: 真机验收 D 组（错误兜底）

- [ ] **D1. 断网启动 → 不弹窗，APP 正常用（不阻塞），console `[app-update] launch check failed`**
- [ ] **D2. 断网点手动检查 → `toast('检查失败，请检查网络')`**
- [ ] **D3. H5 环境（`pnpm dev`）→ 「我的」页只读版本号（无 refresh icon），APP 不报错**

### Step 5: type-check + lint 收尾

- [ ] **跑 type-check**

```bash
pnpm type-check
```

期望：无新增 error（与 `UpdateInfo` / `plus` / `uniCloud` 类型相关的 `@ts-expect-error` 已在代码中标注）。

- [ ] **跑 lint:fix**

```bash
pnpm lint:fix
```

- [ ] **提交收尾（如有 lint 修复）**

```bash
git add -A
git commit -m "chore(app-update): type-check 与 lint 收尾修复"
```

### Step 6: 需求方发布流程闭环（E 组）

- [ ] **E1. HBuilderX 打 WGT 包**（同 appid `__UNI__1F1A5A5` 工程，勾"生成 WGT 资源包"）
- [ ] **E2. uniCloud 后台上传 WGT + 填版本信息**（版本号 / `storeType=WGT` / 更新日志 / `isForce`）
- [ ] **E3. 旧版 APP 启动 → 收到新版本 → 完整走一遍下载安装 → 新版本生效**

---

## 验收完成标志

全部 checklist（A/B/C/D/E）打勾 + `pnpm type-check` 无 error + `pnpm lint:fix` 无报错。
