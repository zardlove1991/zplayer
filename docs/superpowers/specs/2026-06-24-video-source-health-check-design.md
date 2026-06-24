# 视频源健康检测 — 设计 Spec

| 字段 | 值 |
| --- | --- |
| 日期 | 2026-06-24 |
| 状态 | 待用户审阅 |
| 平台范围 | 全平台（H5 + APP-VUE） |
| 触发方式 | 手动（点色点重检 / 编辑页"测试连接"）+ 启动后台（onLaunch） |
| 检测深度 | 连通性 + 接口可用（调用 `getCategories()` 走完整 adapter → HTTP → 解析链路） |
| 存储策略 | 持久化最近 1 次结果/源（Pinia persist），过期阈值 1 小时 |

---

## 1. 背景与目标

### 1.1 背景

zplayer 通过 `ICmsAdapter` 拉取 CMS 视频数据。用户在「我的」页的「数据源」section 配置 1 至 N 个 `Site`（每个含 `id/name/url/type/enabled/ext`），可手动添加、编辑、启用/禁用、切换当前源。

目前没有机制告诉用户「某个源是否还活着」—— 用户在浏览时遇到空白、加载失败才意识到源失效，且无法区分是「源整体挂掉」还是「某集/某分类不可用」。多个用户自建 CMS 源时这个痛点尤其突出。

### 1.2 目标

为每个已配置的 `Site` 提供**轻量级健康检测能力**，让用户在 0 操作成本下看到每个源的状态，并在需要时主动重检或编辑源时验证。

- **连通性 + 接口可用**：调用 `adapter.getCategories()` 走完完整 adapter → HTTP → 解析链路，验证 URL 可达 + API 能正常返回分类数据。这能抓到 URL 写错、CORS、API 改版、源服务下线等真问题。
- **极简 UI**：数据源列表每行一个色点（绿/灰/红），点击重检。详情在 popover 弹层按需展示（延迟、分类数、错误信息、上次检测时间）。
- **被动辅助**：App 启动后异步跑一轮检测并写入 store，结果持久化在 localStorage，启动后立即可见。
- **编辑引导**：源编辑页加「测试连接」按钮，在保存前就能验证 URL 是否填对。

### 1.3 非目标

- ❌ 健康检测覆盖 `getVideoList` / `getPlayUrl` 等更深的链路（耗时太长，弱网下不友好）
- ❌ 历史趋势、折线图、长期统计（单次最新结果够用）
- ❌ 自动定期重检（避免 APP 端耗电与后台流量；启动后台已覆盖"重开 App 时刷新"）
- ❌ 失败源自动通知 / 推送（用户已在 App 内可见）
- ❌ 替换或重写适配器层（检测调用方不感知）
- ❌ 检测缓存策略（只对每个源做一次检测，结果直接入 store）

---

## 2. 架构

### 2.1 模块边界

```
┌──────────────────────────────────────────────────────────────────┐
│  页面层 (UI)                                                       │
│    我的 / 数据源列表  ─ 每行色点 + popover 弹层 + 「重检」按钮     │
│    编辑源页           ─ URL 输入框下方「测试连接」按钮 + 行内结果  │
└──────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────┐
│  协调层 (Composables)                                              │
│    useSiteHealth()                                                │
│      - checkOne(siteId)              ─ 列表点色点重检             │
│      - checkAllInBackground()        ─ 启动后台跑一轮             │
│      - checkOneInline(site)          ─ 编辑页本地检测（不入 store）│
└──────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────┐
│  状态层 (Pinia)                                                    │
│    useSiteHealthStore                                             │
│      - results: Record<siteId, SiteHealth>     (持久化)          │
│      - isChecking: Record<siteId, boolean>     (不持久化)         │
│      - 派生: isStale(siteId), dotClassFor(siteId)               │
└──────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────┐
│  适配器层 (adapters/factory.ts)                                    │
│    createAdapter(site).getCategories()                           │
│      → 测延迟 + 分类数 / 抛错                                     │
└──────────────────────────────────────────────────────────────────┘
```

### 2.2 数据流

#### 启动后台检测
1. `App.vue` `onLaunch` 触发 `checkAllInBackground().catch(console.warn)`
2. `checkAllInBackground` 取出 `siteStore.enabledSites`，进入 worker pool（concurrency=2）
3. 每个 worker 串行消费队列：`checkOne(siteId)` → `createAdapter(site).getCategories()` → 写入 `results[siteId]`
4. UI 通过 Pinia reactivity 实时反映

#### 列表点色点重检
1. 用户点色点 → `onDotTap(siteId)` → `checkOne(siteId)`
2. 若 `isChecking[siteId]` 为真，短路返回 null（同一源重复点击无副作用）
3. 跑完写 store，色点 reactivity 更新

#### 编辑页测试连接
1. 用户在编辑页点「测试连接」→ `checkOneInline({...form, id: 'preview', type: form.type, ext: form.type === 'bilibili' ? { rid: bilibiliRid.value } : form.ext})`
2. 结果仅存在组件本地 `ref<SiteHealth | null>`，**不入 store**（源可能没保存，store 里的 siteId 是真实 id，未保存时无意义）
3. 用户保存后，启动后台检测或下次点色点会再跑一次，store 才有这条数据

---

## 3. 数据模型

```ts
// src/stores/site-health.ts
export type HealthStatus = 'unknown' | 'healthy' | 'unhealthy'

export interface SiteHealth {
  siteId: string         // 关联 site.id
  status: HealthStatus
  latencyMs?: number     // 仅 healthy 时
  categoryCount?: number
  error?: string         // 仅 unhealthy 时
  checkedAt: number      // Date.now()
}

interface SiteHealthState {
  results: Record<string, SiteHealth>   // 持久化
  isChecking: Record<string, boolean>    // 不持久化（in-flight 标记）
}

const STALE_MS = 60 * 60 * 1000  // 1 小时
```

### 色点语义

| 场景 | 色点 | popover 文案 |
|---|---|---|
| 从未检测过 | 灰 | 未检测 — 点击检测 |
| 已禁用 | 灰（不变） | 已禁用（site.enabled=false 时点色点短路） |
| 上次检测已过 1 小时 | 灰 | 数据已过期 (X 分钟前) — 点击重检 |
| 健康 + checkedAt ≤ 1h | 绿 | 健康 — 延迟 Xms · N 分类 |
| 不健康 + checkedAt ≤ 1h | 红 | 检测失败 — <error> |

> 「已禁用」与「未检测」视觉同色（灰），但 popover 文案不同：禁用源点色点触发 `checkOne` 会短路返回 null，popover 直接展示「此源已禁用，无需检测」。

### 派生 getter

```ts
function isStale(siteId: string): boolean {
  const r = results.value[siteId]
  return !!r && Date.now() - r.checkedAt > STALE_MS
}

function dotClassFor(siteId: string): 'dot-healthy' | 'dot-unhealthy' | 'dot-unknown' {
  const r = results.value[siteId]
  if (!r) return 'dot-unknown'
  if (isStale(siteId)) return 'dot-unknown'
  return r.status === 'healthy' ? 'dot-healthy' : 'dot-unhealthy'
}
```

---

## 4. composable 设计

```ts
// src/composables/useSiteHealth.ts
import { useSiteStore } from '@/stores/site'
import { useSiteHealthStore } from '@/stores/site-health'
import { createAdapter } from '@/adapters/factory'
import type { Site } from '@/stores/site'
import type { SiteHealth } from '@/stores/site-health'

export function useSiteHealth() {
  const siteStore = useSiteStore()
  const store = useSiteHealthStore()

  /** 跑一次检测。无 store 写入版本返回纯结果。 */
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

  /** 写入 store 的检查（用于列表点色点重检、启动后台） */
  async function checkOne(siteId: string): Promise<SiteHealth | null> {
    if (store.isChecking[siteId]) return null  // 已在跑，忽略
    const site = siteStore.sites.find(s => s.id === siteId)
    if (!site) return null
    if (!site.enabled) return null            // 禁用源不检查
    store.isChecking[siteId] = true
    try {
      const result = await runCheck(site)
      store.results[siteId] = result
      return result
    }
    finally {
      delete store.isChecking[siteId]
    }
  }

  /** 启动后台检测：仅 enabled 源，concurrency=2 worker pool */
  async function checkAllInBackground(): Promise<void> {
    const enabled = siteStore.enabledSites
    if (!enabled.length) return
    const queue = [...enabled]
    const CONCURRENCY = 2
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) {
        const site = queue.shift()!
        await checkOne(site.id)
      }
    })
    await Promise.all(workers)
  }

  /** 编辑页用：纯检测，不写 store（源可能没保存） */
  async function checkOneInline(site: Site): Promise<SiteHealth> {
    return runCheck(site)
  }

  return { checkOne, checkAllInBackground, checkOneInline }
}
```

### 关键设计决策

- **in-flight 短路**：同一源重复点击返回 null，色点不变（用户在 popover 看到 loading 状态）
- **失败 worker 不退出**：`runCheck` 内部 catch 错误，worker pool 继续消费队列
- **编辑页用 inline 模式**：源未保存时 siteId 不确定，store 写入了反而是孤儿数据
- **不持久化 isChecking**：杀进程后 isChecking 残留的 true 状态会阻塞下次检测；启动后台检测会再跑一次覆盖

---

## 5. UI 集成

### 5.1 「我的」数据源列表

修改 `src/pages/my/index.vue`，每行右侧的「→ 箭头」改成「色点 + 箭头」，色点可点击：

```vue
<view v-for="site in siteStore.sites" :key="site.id" class="source-row" @tap="switchSite(site.id)">
  <view class="source-indicator" :class="{ on: site.id === siteStore.currentSiteId }" />
  <view class="source-detail">
    <text class="source-name">{{ site.name }}</text>
    <text class="source-type">{{ site.type }}</text>
  </view>

  <!-- 新增：色点 + tap 触发 popover -->
  <view
    class="health-dot"
    :class="dotClassFor(site.id)"
    @tap.stop="onDotTap(site.id)"
  />
  <wd-icon name="arrow-right" size="16px" color="var(--zy-text-dim)" @tap.stop="goToSourceEdit(site)" />
</view>
```

**popover 弹层**（使用 `wd-popover` 或 `wd-action-sheet`，跟项目现有惯例保持一致）：
- 标题：「`{site.name}` 健康状态」
- 主体：
  - healthy：`延迟 Xms · N 分类`，副标题 `检测于 X 分钟前`
  - unhealthy：错误信息（`{error}`），副标题 `检测于 X 分钟前`
  - unknown / stale：提示「未检测」或「数据已过期（X 分钟前）」
- 底部：「重新检测」按钮（loading 期间 disabled）

### 5.2 「编辑/新增源」页

修改 `src/pages-sub/source-edit/index.vue`，URL 输入框下方加一行：

```vue
<view class="test-row">
  <wd-button size="small" plain :loading="testing" @tap="onTestConnection">
    测试连接
  </wd-button>
  <text v-if="testResult" class="test-result" :class="testResult.status">
    {{ summarizeTestResult(testResult) }}
  </text>
</view>
```

- 点击 → 用当前表单数据构造临时 site，调 `checkOneInline`
- 结果显示在按钮右侧，3 状态：
  - 绿「健康 (320ms · 24 分类)」
  - 红「失败: <error>」
  - 空（初始 / loading）
- **不写入 store**
- `bilibili` 类型走同一路径（不依赖 URL 字段）

### 5.3 App.vue 启动入口

```ts
import { onLaunch } from '@dcloudio/uni-app'
import { useSiteHealth } from '@/composables/useSiteHealth'
import { useSiteStore } from '@/stores/site'
import { useSiteHealthStore } from '@/stores/site-health'
import { pruneOrphans } from '@/utils/site-health'

onLaunch(() => {
  // 1. 清理 store 里的孤儿（被删除源遗留的 entry）
  const siteStore = useSiteStore()
  const healthStore = useSiteHealthStore()
  healthStore.results = pruneOrphans(healthStore.results, siteStore.sites.map(s => s.id))

  // 2. 异步执行健康检测，不阻塞首屏
  const { checkAllInBackground } = useSiteHealth()
  checkAllInBackground().catch((e) => console.warn('[site-health] launch check failed:', e))
})
```

> `pruneOrphans` 是纯函数：输入 `results: Record<string, SiteHealth>` + `validIds: string[]`，返回过滤后的新 Record（不 mutate 原对象）。App.vue 把结果赋回 `healthStore.results` 触发 Pinia reactivity。

---

## 6. 错误处理与边界情况

| 场景 | 行为 |
|---|---|
| 源已禁用 | 跳过检测；色点灰色 + popover 提示「已禁用」 |
| `getCategories()` 抛错 | 标记 unhealthy，`error` 字段填 `err.message` |
| H5 跨域失败（CORS） | 走 `proxyUrl()` 已处理；若代理也失败仍归类为 unhealthy |
| APP 端明文 HTTP | 沿用现有 `proxyUrl` / 适配器策略，不在本 spec 范围 |
| 用户编辑源后没保存就返回 | 不影响 store（编辑页用 inline，不写 store） |
| 源被删除 | 启动时 `pruneOrphans()`：比对 `site.id` 集合，删 store 里的孤儿 entry |
| `getCategories` 返回空数组 | 仍判 healthy（catCount=0），popover 文案标「无分类数据」 |
| 检测中重复点击 | 短路返回 null，色点不变化（用户在 popover 看到 loading 状态） |
| 启动后台检测期间杀进程 | isChecking 不持久化，重启重新跑（无副作用） |
| `checkAllInBackground` 启动时 `enabledSites` 为空 | 直接 return（无操作） |

---

## 7. 测试策略

### 7.1 单元测试（vitest）

仅测 `src/utils/site-health/format.ts` 下的纯函数：

| 函数 | 测 |
|---|---|
| `dotClassFor(health, isStale)` | 三种状态映射 + 过期降级为 unknown |
| `formatRelativeTime(checkedAt)` | 刚刚 / N 分钟前 / N 小时前 / 数据已过期 |
| `summarizeTestResult(result)` | healthy / unhealthy / unknown 三种文案 |
| `pruneOrphans(results, validIds)` | 移除孤儿、保留有效、空集边界 |

测试文件：`src/utils/site-health/__tests__/format.test.ts`

### 7.2 手动验证

`getCategories()` 走真实 HTTP，必须手动验证：

- **H5**：本地 dev server 启动后，「我的 → 数据源」看 4-5 个内置源是否在数秒内全部变绿
- **APP 真机**：同上，色点 + popover 弹层交互
- **错误源**：临时添加一个 url 填错的源，验证色点变红 + popover 显示具体错误
- **过期降级**：把系统时间调前 2 小时，色点应变灰 + popover 标「数据已过期」
- **编辑页测试**：填一个不存在的 URL，保存前点测试，验证红字 + 错误信息

---

## 8. 文件结构

### 新增

| 文件 | 职责 |
|---|---|
| `src/stores/site-health.ts` | Pinia store（results + isChecking + 派生 getter） |
| `src/composables/useSiteHealth.ts` | 检测入口（checkOne / checkAllInBackground / checkOneInline） |
| `src/utils/site-health/format.ts` | 纯函数：dotClassFor / formatRelativeTime / summarizeTestResult / pruneOrphans |
| `src/utils/site-health/index.ts` | 公共导出 |
| `src/utils/site-health/__tests__/format.test.ts` | 4 个纯函数的 vitest 单测 |

### 修改

| 文件 | 变更 |
|---|---|
| `src/App.vue` | `onLaunch` 加 `checkAllInBackground()` fire-and-forget |
| `src/pages/my/index.vue` | 数据源行加色点 + popover 弹层 + 「重检」按钮 |
| `src/pages-sub/source-edit/index.vue` | URL 输入框下方加「测试连接」按钮 + 行内结果 |

### 不修改

- 任何 `src/adapters/**`（检测在适配器之上）
- `src/stores/site.ts`（仅读 `enabledSites` / `sites.find()`）
- `src/composables/useFilm.ts` / `useSource.ts`（视频浏览不感知健康检测）

---

## 9. 已知不在本 spec 范围

- ❌ 检测 `getVideoList` / `getPlayUrl` 等更深的链路
- ❌ 历史趋势、折线图、长期统计
- ❌ 自动定期重检、Push 通知
- ❌ 检测缓存 / 批量检测进度条 / 中途取消
- ❌ 加密源 / 直播流 / 鉴权失败的特殊处理（沿用现有 catch-all）
