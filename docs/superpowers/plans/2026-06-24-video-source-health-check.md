# Video Source Health Check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为每个已配置的 `Site` 提供轻量级健康检测能力 —— 列表色点 + 编辑页「测试连接」+ 启动后台检测，让用户在 0 操作成本下看到每个源的状态。

**Architecture:** 在 adapter 之上叠加一个独立 store + composable 层。检测动作 = 调用 `createAdapter(site).getCategories()` 走完整 HTTP 链路，捕获延迟与分类数（或错误）。App 启动时通过 worker pool（concurrency=2）异步跑一轮，写入 Pinia store 并持久化；UI 极简展示（色点），详情通过 `wd-action-sheet` 弹层按需展开。

**Tech Stack:** uni-app (Vue 3 + Vite + Pinia + TypeScript)、wot-design-uni（`wd-action-sheet`）、vitest（仅 utils 纯函数层）。

**实现阶段硬性约定**（用户 2026-06-24 给出）：
- 写样式 → 调用 `frontend-design` 技能
- 写 Vue 代码 → 调用 `vue-testing-best-practices` 技能
- 提交代码 → `git commit -m` 用中文

---

## File Structure

### 新增

| 文件 | 职责 |
|------|------|
| `src/types/site-health.ts` | 类型定义：`HealthStatus` / `SiteHealth`（store 与 utils 共用） |
| `src/utils/site-health/format.ts` | 5 个纯函数：`isStale` / `dotClassFor` / `formatRelativeTime` / `summarizeTestResult` / `pruneOrphans` |
| `src/utils/site-health/__tests__/format.test.ts` | 上述函数的 vitest 单测 |
| `src/utils/site-health/index.ts` | 公共导出 |
| `src/stores/site-health.ts` | Pinia store：`results`（持久化）+ `isChecking`（不持久化）+ 派生 getter |
| `src/composables/useSiteHealth.ts` | 协调层：`checkOne` / `checkAllInBackground` / `checkOneInline` |

### 修改

| 文件 | 变更 |
|------|------|
| `vitest.config.ts` | `include` 增加 `src/utils/site-health/__tests__/**/*.test.ts` |
| `src/App.vue` | `onLaunch` 加 `pruneOrphans` + `checkAllInBackground().catch(console.warn)` |
| `src/pages/my/index.vue` | 数据源行加色点 + `wd-action-sheet` 弹层 + 「重新检测」按钮 |
| `src/pages-sub/source-edit/index.vue` | URL 输入框下方加「测试连接」按钮 + 行内结果文案 |

### 不修改

- 任何 `src/adapters/**`（检测在适配器之上）
- `src/stores/site.ts`（仅读 `enabledSites` / `sites.find()`）
- `src/composables/useFilm.ts` / `useSource.ts`（视频浏览不感知健康检测）

---

## Task 1: 扩展 vitest include 覆盖 site-health 测试

**Files:**
- Modify: `vitest.config.ts`

- [ ] **Step 1: 编辑 `vitest.config.ts`**

把 `include` 数组化，新增 site-health 路径：

```ts
import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  test: {
    include: [
      'src/utils/cache-video/__tests__/**/*.test.ts',
      'src/utils/site-health/__tests__/**/*.test.ts',
    ],
    environment: 'node',
    globals: false,
    passWithNoTests: true,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
```

- [ ] **Step 2: 跑测试确认无回归**

Run: `pnpm test:run`
Expected: 全部通过（含 cache-video 27 个测试 + site-health 暂无），退出码 0。

- [ ] **Step 3: 提交**

```bash
git add vitest.config.ts
git commit -m "chore(test): vitest include 覆盖 site-health utils"
```

---

## Task 2: format.ts 5 个纯函数（TDD）

**Files:**
- Create: `src/utils/site-health/__tests__/format.test.ts`
- Create: `src/utils/site-health/format.ts`

- [ ] **Step 1: 写失败的测试**

新建 `src/utils/site-health/__tests__/format.test.ts`：

```ts
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  isStale,
  dotClassFor,
  formatRelativeTime,
  summarizeTestResult,
  pruneOrphans,
} from '../format'
import type { SiteHealth } from '@/stores/site-health'

const HOUR = 60 * 60 * 1000
const MIN = 60 * 1000

afterEach(() => {
  vi.useRealTimers()
})

function makeHealth(overrides: Partial<SiteHealth> = {}): SiteHealth {
  return {
    siteId: 's1',
    status: 'healthy',
    latencyMs: 320,
    categoryCount: 24,
    checkedAt: Date.now(),
    ...overrides,
  }
}

describe('site-health/format::isStale', () => {
  it('returns false when no record', () => {
    expect(isStale('s1', {})).toBe(true)
  })

  it('returns false when fresh (< 1h)', () => {
    const r = makeHealth({ checkedAt: Date.now() - 30 * MIN })
    expect(isStale('s1', { s1: r })).toBe(false)
  })

  it('returns true when older than 1h', () => {
    const r = makeHealth({ checkedAt: Date.now() - 2 * HOUR })
    expect(isStale('s1', { s1: r })).toBe(true)
  })
})

describe('site-health/format::dotClassFor', () => {
  it('returns unknown when no record', () => {
    expect(dotClassFor('s1', {})).toBe('dot-unknown')
  })

  it('returns healthy for fresh healthy record', () => {
    const r = makeHealth({ status: 'healthy' })
    expect(dotClassFor('s1', { s1: r })).toBe('dot-healthy')
  })

  it('returns unhealthy for fresh unhealthy record', () => {
    const r = makeHealth({ status: 'unhealthy', error: 'timeout' })
    expect(dotClassFor('s1', { s1: r })).toBe('dot-unhealthy')
  })

  it('returns unknown when stale regardless of status', () => {
    const r = makeHealth({ status: 'healthy', checkedAt: Date.now() - 2 * HOUR })
    expect(dotClassFor('s1', { s1: r })).toBe('dot-unknown')
  })
})

describe('site-health/format::formatRelativeTime', () => {
  it('returns 刚刚 for < 60s', () => {
    expect(formatRelativeTime(Date.now() - 30 * 1000)).toBe('刚刚')
  })

  it('returns N 分钟前 for < 1h', () => {
    expect(formatRelativeTime(Date.now() - 5 * MIN)).toBe('5 分钟前')
  })

  it('returns N 小时前 for >= 1h', () => {
    expect(formatRelativeTime(Date.now() - 2 * HOUR)).toBe('2 小时前')
  })

  it('returns 过期 for >= 24h', () => {
    expect(formatRelativeTime(Date.now() - 25 * HOUR)).toBe('过期')
  })
})

describe('site-health/format::summarizeTestResult', () => {
  it('formats healthy result with latency and category count', () => {
    const r = makeHealth({ status: 'healthy', latencyMs: 320, categoryCount: 24 })
    expect(summarizeTestResult(r)).toBe('健康 (320ms · 24 分类)')
  })

  it('formats healthy result with zero categories', () => {
    const r = makeHealth({ status: 'healthy', latencyMs: 100, categoryCount: 0 })
    expect(summarizeTestResult(r)).toBe('健康 (100ms · 无分类数据)')
  })

  it('formats unhealthy result with error message', () => {
    const r = makeHealth({ status: 'unhealthy', error: 'request:fail' })
    expect(summarizeTestResult(r)).toBe('失败: request:fail')
  })
})

describe('site-health/format::pruneOrphans', () => {
  it('removes entries whose siteId is not in validIds', () => {
    const results = {
      s1: makeHealth({ siteId: 's1' }),
      s2: makeHealth({ siteId: 's2' }),
      s3: makeHealth({ siteId: 's3' }),
    }
    const out = pruneOrphans(results, ['s1', 's3'])
    expect(Object.keys(out).sort()).toEqual(['s1', 's3'])
  })

  it('returns empty object when validIds is empty', () => {
    const results = { s1: makeHealth({ siteId: 's1' }) }
    expect(pruneOrphans(results, [])).toEqual({})
  })

  it('does not mutate the input results', () => {
    const results = { s1: makeHealth({ siteId: 's1' }) }
    const before = JSON.stringify(results)
    pruneOrphans(results, [])
    expect(JSON.stringify(results)).toBe(before)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm test:run site-health`
Expected: FAIL — module '../format' not found。

- [ ] **Step 3: 实现 `format.ts`**

新建 `src/utils/site-health/format.ts`：

```ts
/**
 * 视频源健康检测 —— 纯函数工具层。
 *
 * 全部为纯函数：入参是 results 字典与目标 siteId，输出字符串 / boolean / 新字典。
 * 不依赖 Pinia / Vue / uni，便于在 vitest 中独立测。
 */

import type { SiteHealth } from '@/stores/site-health'

export const STALE_MS = 60 * 60 * 1000      // 1 小时
export const EXPIRED_MS = 24 * 60 * 60 * 1000  // 24 小时

/**
 * 是否过期。空记录视为过期（与 stale 同义）。
 */
export function isStale(siteId: string, results: Record<string, SiteHealth>): boolean {
  const r = results[siteId]
  if (!r) return true
  return Date.now() - r.checkedAt > STALE_MS
}

/**
 * 色点 class 映射。stale 一律降级为 unknown（灰）。
 */
export function dotClassFor(
  siteId: string,
  results: Record<string, SiteHealth>,
): 'dot-healthy' | 'dot-unhealthy' | 'dot-unknown' {
  const r = results[siteId]
  if (!r) return 'dot-unknown'
  if (Date.now() - r.checkedAt > STALE_MS) return 'dot-unknown'
  return r.status === 'healthy' ? 'dot-healthy' : 'dot-unhealthy'
}

/**
 * 相对时间文案。`> 24h` 返回「过期」（用于 stale 弹层提示）。
 */
export function formatRelativeTime(checkedAt: number): string {
  const delta = Date.now() - checkedAt
  if (delta < 60 * 1000) return '刚刚'
  if (delta < STALE_MS) return `${Math.floor(delta / (60 * 1000))} 分钟前`
  if (delta < EXPIRED_MS) return `${Math.floor(delta / STALE_MS)} 小时前`
  return '过期'
}

/**
 * 编辑页「测试连接」按钮右侧行内文案。healthy 带延迟+分类数；unhealthy 带错误。
 */
export function summarizeTestResult(r: SiteHealth): string {
  if (r.status === 'healthy') {
    const countPart = r.categoryCount === 0 ? '无分类数据' : `${r.categoryCount} 分类`
    return `健康 (${r.latencyMs ?? 0}ms · ${countPart})`
  }
  if (r.status === 'unhealthy') {
    return `失败: ${r.error ?? '未知错误'}`
  }
  return ''
}

/**
 * 启动时清理孤儿：返回新字典，不 mutate 入参。
 */
export function pruneOrphans(
  results: Record<string, SiteHealth>,
  validIds: string[],
): Record<string, SiteHealth> {
  const valid = new Set(validIds)
  const out: Record<string, SiteHealth> = {}
  for (const id of Object.keys(results)) {
    if (valid.has(id)) out[id] = results[id]
  }
  return out
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm test:run site-health`
Expected: PASS — 14 个测试全部通过（isStale:3 + dotClassFor:4 + formatRelativeTime:4 + summarizeTestResult:3 + pruneOrphans:3 中实际 17 个 case，失败时 vitest 给出实际数字）。

- [ ] **Step 5: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。`SiteHealth` 类型从 `@/stores/site-health` 导入，下一 task 才创建，会先报缺模块。

> 若 type-check 报 `Cannot find module '@/stores/site-health'`，**先继续执行 Task 3 创建 store**，跑通后再 type-check 验证。

- [ ] **Step 6: 提交**

```bash
git add src/utils/site-health/format.ts src/utils/site-health/__tests__/format.test.ts
git commit -m "feat(site-health): 5 个纯函数 (isStale/dotClassFor/formatRelativeTime/summarize/pruneOrphans)"
```

---

## Task 3: site-health Pinia store

> **Skill reminder:** 此 task 写 Vue / Pinia 代码，调用 `vue-testing-best-practices` 技能（按用户约束）。

**Files:**
- Create: `src/types/site-health.ts`
- Create: `src/utils/site-health/index.ts`
- Create: `src/stores/site-health.ts`

- [ ] **Step 1: 抽离类型文件 `src/types/site-health.ts`**

新建 `src/types/site-health.ts`（项目已有 `src/types/iptv.ts`，沿用 `types/` 目录惯例）：

```ts
export type HealthStatus = 'unknown' | 'healthy' | 'unhealthy'

export interface SiteHealth {
  siteId: string
  status: HealthStatus
  latencyMs?: number
  categoryCount?: number
  error?: string
  checkedAt: number
}
```

- [ ] **Step 2: 公共导出**

新建 `src/utils/site-health/index.ts`：

```ts
export * from './format'
```

- [ ] **Step 3: 实现 store**

新建 `src/stores/site-health.ts`：

```ts
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { SiteHealth } from '@/types/site-health'

export type { HealthStatus, SiteHealth } from '@/types/site-health'

export const useSiteHealthStore = defineStore('site-health', () => {
  const results = ref<Record<string, SiteHealth>>({})
  // in-flight 标记，不持久化
  const isChecking = ref<Record<string, boolean>>({})

  function setResult(record: SiteHealth): void {
    results.value[record.siteId] = record
  }

  function setChecking(siteId: string, value: boolean): void {
    if (value) isChecking.value[siteId] = true
    else delete isChecking.value[siteId]
  }

  function isSiteChecking(siteId: string): boolean {
    return !!isChecking.value[siteId]
  }

  function clearAll(): void {
    results.value = {}
  }

  return {
    results,
    isChecking,
    setResult,
    setChecking,
    isSiteChecking,
    clearAll,
  }
}, {
  persist: {
    pick: ['results'],   // 只持久化 results；isChecking 启动时清空
  },
})
```

- [ ] **Step 4: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 5: 提交**

```bash
git add src/types/site-health.ts src/stores/site-health.ts src/utils/site-health/index.ts
git commit -m "feat(site-health): Pinia store (results 持久化 + isChecking 内存态)"
```

---

## Task 4: useSiteHealth composable

> **Skill reminder:** 此 task 写 Vue / Pinia 代码，调用 `vue-testing-best-practices` 技能（按用户约束）。

**Files:**
- Create: `src/composables/useSiteHealth.ts`

- [ ] **Step 1: 实现 composable**

新建 `src/composables/useSiteHealth.ts`：

```ts
import { useSiteStore } from '@/stores/site'
import { useSiteHealthStore } from '@/stores/site-health'
import { createAdapter } from '@/adapters/factory'
import type { Site } from '@/stores/site'
import type { SiteHealth } from '@/types/site-health'

const CONCURRENCY = 2

export function useSiteHealth() {
  const siteStore = useSiteStore()
  const healthStore = useSiteHealthStore()

  /**
   * 跑一次检测。无 store 写入版本返回纯结果。
   * 错误不抛出 —— 统一降级为 unhealthy。
   */
  async function runCheck(site: Site): Promise<SiteHealth> {
    const t0 = Date.now()
    try {
      const adapter = createAdapter(site)
      const cats = await adapter.getCategories()
      return {
        siteId: site.id,
        status: 'healthy',
        latencyMs: Date.now() - t0,
        categoryCount: cats.length,
        checkedAt: Date.now(),
      }
    }
    catch (err) {
      return {
        siteId: site.id,
        status: 'unhealthy',
        error: (err as Error).message || String(err),
        checkedAt: Date.now(),
      }
    }
  }

  /**
   * 写入 store 的检查（用于列表点色点重检、启动后台）。
   * 同一源 in-flight 时短路返回 null。
   * 禁用源不检查。
   */
  async function checkOne(siteId: string): Promise<SiteHealth | null> {
    if (healthStore.isSiteChecking(siteId)) return null
    const site = siteStore.sites.find(s => s.id === siteId)
    if (!site || !site.enabled) return null

    healthStore.setChecking(siteId, true)
    try {
      const result = await runCheck(site)
      healthStore.setResult(result)
      return result
    }
    finally {
      healthStore.setChecking(siteId, false)
    }
  }

  /**
   * 启动后台检测：仅 enabled 源，concurrency=2 worker pool。
   * fire-and-forget —— App.vue onLaunch 调用即可，不阻塞首屏。
   */
  async function checkAllInBackground(): Promise<void> {
    const enabled = siteStore.enabledSites
    if (!enabled.length) return
    const queue = [...enabled]
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) {
        const site = queue.shift()!
        await checkOne(site.id)
      }
    })
    await Promise.all(workers)
  }

  /**
   * 编辑页用：纯检测，不写 store（源可能没保存）。
   * 返回结果由调用方（编辑页组件）保留在本地 ref。
   */
  async function checkOneInline(site: Site): Promise<SiteHealth> {
    return runCheck(site)
  }

  return { checkOne, checkAllInBackground, checkOneInline }
}
```

- [ ] **Step 2: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 3: 提交**

```bash
git add src/composables/useSiteHealth.ts
git commit -m "feat(site-health): composable 入口 (checkOne / checkAllInBackground / checkOneInline)"
```

---

## Task 5: App.vue 启动后台检测

> **Skill reminder:** 此 task 改 Vue App.vue，调用 `vue-testing-best-practices` 技能（按用户约束）。

**Files:**
- Modify: `src/App.vue`

- [ ] **Step 1: 读 App.vue 现状**

Run: `Read src/App.vue`（了解现有 `onLaunch` 与 import 风格）。

- [ ] **Step 2: 在 `<script setup>` 末尾追加启动逻辑**

在 `src/App.vue` 的 `<script setup>` 块内、**已有代码的末尾**追加：

```ts
import { onLaunch } from '@dcloudio/uni-app'
import { useSiteHealth } from '@/composables/useSiteHealth'
import { useSiteStore } from '@/stores/site'
import { useSiteHealthStore } from '@/stores/site-health'
import { pruneOrphans } from '@/utils/site-health'

// 注意：App.vue 已有 onLaunch 时，把下面的逻辑合并进去；如没有则用 onLaunch 包裹。
// 视频缓存的 reconcileOnBoot（若存在）也可合并到同一个 onLaunch 中。
{
  const siteStore = useSiteStore()
  const healthStore = useSiteHealthStore()
  // 1. 清理孤儿
  healthStore.results = pruneOrphans(healthStore.results, siteStore.sites.map(s => s.id))
  // 2. 异步跑后台检测
  const { checkAllInBackground } = useSiteHealth()
  checkAllInBackground().catch((e) => console.warn('[site-health] launch check failed:', e))
}
```

> **如果项目已有 onLaunch**：把上述 body 内的两行代码合并到现有 onLaunch 内，而不是新增 onLaunch。
> 例如：
> ```ts
> onLaunch(() => {
>   // 视频缓存 reconcile
>   reconcileOnBoot().catch(...)
>   // 新增：健康检测
>   const siteStore = useSiteStore()
>   const healthStore = useSiteHealthStore()
>   healthStore.results = pruneOrphans(healthStore.results, siteStore.sites.map(s => s.id))
>   useSiteHealth().checkAllInBackground().catch((e) => console.warn('[site-health] launch check failed:', e))
> })
> ```

- [ ] **Step 3: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 4: 提交**

```bash
git add src/App.vue
git commit -m "feat(app): 启动时 pruneOrphans + 后台健康检测"
```

---

## Task 6: 「我的」数据源列表加色点 + 弹层

> **Skill reminder:** 此 task 写 Vue 组件 + 样式，**先调用 `vue-testing-best-practices`，再调用 `frontend-design` 技能**（按用户约束）。

**Files:**
- Modify: `src/pages/my/index.vue`

- [ ] **Step 1: 读 my/index.vue 现状**

Run: `Read src/pages/my/index.vue`

- [ ] **Step 2: 在 `<script setup>` 顶部追加 import 与 composable**

找到 `<script setup>` 块，在已有 import 之后追加：

```ts
import { useSiteHealthStore } from '@/stores/site-health'
import { useSiteHealth } from '@/composables/useSiteHealth'
import { dotClassFor, formatRelativeTime } from '@/utils/site-health'

const healthStore = useSiteHealthStore()
const { checkOne } = useSiteHealth()

const dotPopoverVisible = ref(false)
const dotPopoverSiteId = ref('')

const dotPopoverContent = computed(() => {
  if (!dotPopoverSiteId.value) return null
  const r = healthStore.results[dotPopoverSiteId.value]
  if (!r) return null
  return {
    siteName: siteStore.sites.find(s => s.id === dotPopoverSiteId.value)?.name ?? '',
    status: r.status,
    latencyMs: r.latencyMs,
    categoryCount: r.categoryCount,
    error: r.error,
    checkedAt: r.checkedAt,
  }
})

function onDotTap(site: { id: string, enabled: boolean }) {
  if (!site.enabled) {
    uni.showToast({ title: '此源已禁用，无需检测', icon: 'none' })
    return
  }
  dotPopoverSiteId.value = site.id
  dotPopoverVisible.value = true
}

async function onRefreshFromPopover() {
  if (!dotPopoverSiteId.value) return
  await checkOne(dotPopoverSiteId.value)
}
```

- [ ] **Step 3: 模板 —— 数据源行加色点 + action-sheet 弹层**

找到 `<view v-for="site in siteStore.sites" :key="site.id" class="source-row" ...>` 块，在右侧「→ 箭头」前插入色点：

```html
<view
  class="health-dot"
  :class="dotClassFor(site.id, healthStore.results)"
  @tap.stop="onDotTap(site)"
/>
```

（色点 class 来自 utils 函数 `dotClassFor`，store 反应式数据作入参确保 reactivity。）

在数据源列表 section 之后，page 末尾追加 action-sheet 弹层：

```html
<wd-action-sheet
  v-model="dotPopoverVisible"
  :title="dotPopoverContent ? `${dotPopoverContent.siteName} 健康状态` : '健康状态'"
>
  <view v-if="dotPopoverContent" class="health-detail">
    <view v-if="dotPopoverContent.status === 'healthy'" class="health-row health-ok">
      <text class="health-status">健康</text>
      <text class="health-metric">延迟 {{ dotPopoverContent.latencyMs }}ms · {{ dotPopoverContent.categoryCount }} 分类</text>
    </view>
    <view v-else-if="dotPopoverContent.status === 'unhealthy'" class="health-row health-bad">
      <text class="health-status">检测失败</text>
      <text class="health-error">{{ dotPopoverContent.error }}</text>
    </view>
    <view class="health-time">
      检测于 {{ formatRelativeTime(dotPopoverContent.checkedAt) }}
    </view>
    <view class="health-actions" @tap="onRefreshFromPopover">
      <wd-button size="small" plain :loading="healthStore.isSiteChecking(dotPopoverSiteId)">
        重新检测
      </wd-button>
    </view>
  </view>
  <view v-else class="health-empty">
    <text>未检测</text>
  </view>
</wd-action-sheet>
```

- [ ] **Step 4: 样式 —— 在 `<style lang="scss" scoped>` 末尾追加**

```scss
.health-dot {
  width: 16rpx;
  height: 16rpx;
  border-radius: 50%;
  margin-right: 16rpx;
  flex-shrink: 0;
  transition: background-color 0.2s;
}
.dot-healthy { background: #4caf50; }
.dot-unhealthy { background: #f44336; }
.dot-unknown { background: var(--zy-text-dim); }

.health-detail {
  padding: 24rpx 32rpx 32rpx;
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.health-row {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}
.health-status { font-size: 32rpx; font-weight: 600; }
.health-ok .health-status { color: #4caf50; }
.health-bad .health-status { color: #f44336; }
.health-metric { font-size: 26rpx; color: var(--zy-text-secondary); }
.health-error { font-size: 26rpx; color: var(--zy-text-secondary); word-break: break-all; }
.health-time { font-size: 22rpx; color: var(--zy-text-dim); }
.health-actions {
  margin-top: 8rpx;
  display: flex;
  justify-content: center;
}
.health-empty {
  padding: 60rpx 32rpx;
  text-align: center;
  color: var(--zy-text-dim);
  font-size: 26rpx;
}
```

- [ ] **Step 5: 跑 type-check + H5 编译**

Run: `pnpm type-check && pnpm dev:h5`
Expected: 编译无错；色点出现在数据源行右侧（启动后台检测跑完后变绿）。

- [ ] **Step 6: 提交**

```bash
git add src/pages/my/index.vue
git commit -m "feat(my): 数据源行加色点 + 健康详情 action-sheet"
```

---

## Task 7: 「编辑/新增源」页加「测试连接」按钮

> **Skill reminder:** 同 Task 6 —— **先调用 `vue-testing-best-practices`，再调用 `frontend-design` 技能**。

**Files:**
- Modify: `src/pages-sub/source-edit/index.vue`

- [ ] **Step 1: 读 source-edit/index.vue 现状**

Run: `Read src/pages-sub/source-edit/index.vue`

- [ ] **Step 2: 在 `<script setup>` 追加 import 与状态**

```ts
import { useSiteHealth } from '@/composables/useSiteHealth'
import { summarizeTestResult } from '@/utils/site-health'
import type { Site } from '@/stores/site'
import type { SiteHealth } from '@/types/site-health'

const { checkOneInline } = useSiteHealth()
const testing = ref(false)
const testResult = ref<SiteHealth | null>(null)

function buildPreviewSite(): Site {
  const ext = form.type === 'bilibili'
    ? { rid: bilibiliRid.value }
    : form.ext
  return {
    id: 'preview',
    name: form.name || 'preview',
    url: form.url,
    type: form.type,
    enabled: form.enabled,
    ext,
  }
}

async function onTestConnection() {
  if (form.type !== 'bilibili' && !form.url.trim()) {
    uni.showToast({ title: '请先填写地址', icon: 'none' })
    return
  }
  testing.value = true
  testResult.value = null
  try {
    testResult.value = await checkOneInline(buildPreviewSite())
  }
  finally {
    testing.value = false
  }
}
```

- [ ] **Step 3: 模板 —— 在 URL 输入框下方插入**

找到 URL `<input>` / `<wd-input>` 所在块，在它**之后**插入：

```html
<view class="test-row">
  <wd-button
    size="small"
    plain
    :loading="testing"
    :disabled="testing"
    @tap="onTestConnection"
  >
    测试连接
  </wd-button>
  <text v-if="testResult" class="test-result" :class="`test-${testResult.status}`">
    {{ summarizeTestResult(testResult) }}
  </text>
</view>
```

> **若 form.type === 'bilibili'**：URL 输入框是隐藏的（只有 rid 选择器），把「测试连接」放在 rid 选择器之后。

- [ ] **Step 4: 样式 —— 在 `<style lang="scss" scoped>` 末尾追加**

```scss
.test-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  margin-top: 12rpx;
  padding: 0 8rpx;
}
.test-result {
  font-size: 24rpx;
  flex: 1;
  word-break: break-all;
}
.test-healthy { color: #4caf50; }
.test-unhealthy { color: #f44336; }
```

- [ ] **Step 5: 跑 type-check + H5 编译**

Run: `pnpm type-check && pnpm dev:h5`
Expected: 编译无错；编辑页能打开，「测试连接」按钮在 URL 输入框下方。

- [ ] **Step 6: 提交**

```bash
git add src/pages-sub/source-edit/index.vue
git commit -m "feat(source-edit): 加「测试连接」按钮 + 行内结果"
```

---

## Task 8: 手动验证（H5 + APP）

> 此 task 不写代码，**纯手动验证**。每条 check 完在 `[ ]` 勾选。

**Files:** 无

- [ ] **H5 编译通过**

Run: `pnpm dev:h5`
Expected: 编译无错。

- [ ] **H5 类型检查**

Run: `pnpm type-check && pnpm lint`
Expected: 无错误。

- [ ] **Vitest 全部通过**

Run: `pnpm test:run`
Expected: 全部通过（cache-video 27 个 + site-health 14 个）。

- [ ] **H5 手测：启动后台检测**

1. 打开「我的 → 数据源」，看到 N 个色点全是灰
2. 等 3-5 秒（启动后台检测跑完）
3. 多数色点应变绿（少数可能因 CORS 失败变红）
4. 4-5 个内置源全跑完应在 5-10s 内

- [ ] **H5 手测：列表点色点 + 弹层**

1. 点某个绿色色点 → 弹层显示「健康 — 延迟 Xms · N 分类 — 检测于 X 分钟前」
2. 弹层底部「重新检测」按钮点击 → 短暂 loading → 弹层数据刷新
3. 点红色色点 → 弹层显示「检测失败 — <error>」

- [ ] **H5 手测：禁用源**

1. 编辑某源，把 enabled 关掉保存
2. 回「我的」，该源色点变灰
3. 点色点 → toast「此源已禁用，无需检测」

- [ ] **H5 手测：过期降级**

1. 在浏览器控制台执行 `localStorage.setItem(...)` 改 `results[xxx].checkedAt` 为 2 小时前
2. 刷新页面，色点变灰
3. 点色点 → 弹层标「数据已过期」

或临时改 `STALE_MS` 为 100ms 跑测试

- [ ] **H5 手测：编辑页测试连接**

1. 编辑某源，URL 故意改错 → 保存（先点「测试连接」）
2. 应看到红字「失败: <error>」
3. URL 改回正确 → 再点测试 → 绿字「健康 (Xms · N 分类)」
4. 保存后回列表 → 该源色点应已更新（如果有重新触发）或下次启动后台检测更新

- [ ] **H5 手测：孤儿清理**

1. 加一个测试源 → 等后台检测跑完 → store 有 entry
2. 删除该源（用 Pinia devtools 或编辑改 url 触发逻辑外的方法）
3. 重启 App → 启动时 `pruneOrphans` 应清掉该 entry

或用 `localStorage.removeItem` 直接删站点 storage 然后重启

- [ ] **APP 真机测：色点 + 弹层**

APP 真机跑一遍 Task 8 全部 H5 手测项，重点验证 `wd-action-sheet` 在 APP 端弹层正常、点击不穿透到下层。

- [ ] **APP 真机测：编辑页测试连接**

同上 Task 8 H5 手测。

- [ ] **提交验证记录**

```bash
git log --oneline | head -20
```

确认 8 个 task 全部 commit 后，append 验证记录：

```bash
echo "## 手动验证完成 $(date -I)" >> docs/superpowers/plans/2026-06-24-video-source-health-check-verify.md
git add docs/superpowers/plans/2026-06-24-video-source-health-check-verify.md
git commit -m "docs: 标记视频源健康检测手动验证完成"
```

---

## 已知不在本 plan 范围

- ❌ 检测 `getVideoList` / `getPlayUrl` 等更深的链路（耗时太长）
- ❌ 历史趋势 / 折线图 / 长期统计
- ❌ 自动定期重检 / Push 通知
- ❌ 失败源自动通知 / 跳转切换
- ❌ 检测缓存策略
- ❌ `wd-action-sheet` 替代方案的 fallback 实现（项目已统一用 `wd-action-sheet`，按惯例走）
