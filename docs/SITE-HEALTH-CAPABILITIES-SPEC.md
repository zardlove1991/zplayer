# 站点健康检查能力级粒度（P1 Spec）

> 状态：设计待 review · 2026-07-31
> 前置：P0（`docs/SITE-HEALTH-PROBE-SPEC.md`）已实现——`runCheck` 加 `getVideoList` 联网探测
> brainstorming 决策：list+search 两能力平等 / 抛错=fail·空结果=ok / 任一 fail=degraded / 思路 A（平等，泛滥风险观察后再加容错）
> 关联代码：`src/types/site-health.ts`、`src/composables/useSiteHealth.ts`、`src/utils/site-health/format.ts`、`src/pages/my/index.vue`
> 关联测试：`src/utils/site-health/__tests__/format.test.ts`（纯函数，TDD 友好）

## 1. 背景与目标

P0 让 `runCheck` 真联网测 `getVideoList`，解决了 bilibili 假健康。但 status 仍是**二元**（healthy/unhealthy），表达不了「部分能力挂」——例如 list 接口活、search 接口挂，用户能浏览列表但搜索失效，色点该绿还是红？

**P1 目标**：能力级粒度 + degraded 中间态
- 拆 `list` / `search` 两个独立能力，各自探测、互不影响
- 加 `degraded` 状态（部分能力挂）
- 色点三色（绿/黄/红）+ popover 显示分项

## 2. 决策（brainstorming 已确认）

| 决策 | 选择 | 理由 |
|---|---|---|
| 测哪些能力 | `list` + `search` | 覆盖浏览 + 搜索主功能；不加 detail/play（避免固定 bvid 误报） |
| fail 定义 | **抛错** = fail；正常返回（含空结果）= ok | 避免「搜索词无结果」误判接口挂 |
| degraded 判定 | 任一 fail = degraded；全 fail = unhealthy；全 ok = healthy | 简单一致 |
| search 稳健性 | 思路 A（list/search 平等） | 简单 + 语义清晰；search 不稳导致黄色泛滥的风险，观察后再加「连续 N 次失败才标 fail」容错（YAGNI） |

## 3. 类型设计

```ts
// src/types/site-health.ts
export type HealthStatus = 'unknown' | 'healthy' | 'degraded' | 'unhealthy'  // 新增 degraded

export type CapabilityStatus = 'ok' | 'fail'

export interface SiteHealth {
  siteId: string
  status: HealthStatus
  latencyMs?: number
  categoryCount?: number
  error?: string
  checkedAt: number
  /** P1 新增：能力分项。缺键 = 未探测（向后兼容老记录） */
  capabilities?: {
    list?: CapabilityStatus
    search?: CapabilityStatus
  }
}
```

**向后兼容**：`capabilities` 可选 → 老记录无影响；`HealthStatus` 加 `degraded` → 老代码里 `=== 'healthy'` / `=== 'unhealthy'` 判断不变，但**若有 `else` 兜底把「非 healthy」当 unhealthy，degraded 会被误判**——需检查所有 status 消费点（见 §6、§7）。

## 4. runCheck 改动（核心）

测 `list` + `search` 两个能力，**独立 try/catch**，按规则算 status：

```ts
// src/composables/useSiteHealth.ts::runCheck
async function runCheck(site: Site): Promise<SiteHealth> {
  const t0 = Date.now()

  // adapter 创建失败 = 两个能力都测不了，直接 unhealthy
  let adapter
  try {
    adapter = createAdapter(site)
  }
  catch (err) {
    return {
      siteId: site.id, status: 'unhealthy',
      error: `adapter 创建失败: ${(err as Error).message}`,
      checkedAt: Date.now(),
    }
  }

  const capabilities: NonNullable<SiteHealth['capabilities']> = {}
  const errors: string[] = []
  let categoryCount: number | undefined

  // 能力 1: list（getCategories + getVideoList）
  try {
    const cats = await adapter.getCategories()
    categoryCount = cats.length
    if (cats.length > 0)
      await adapter.getVideoList(cats[0].id, 1)
    capabilities.list = 'ok'
  }
  catch (err) {
    capabilities.list = 'fail'
    errors.push(`list: ${(err as Error).message}`)
  }

  // 能力 2: search（固定关键词「测试」，1 页；空结果也算 ok）
  try {
    await adapter.search('测试', 1)
    capabilities.search = 'ok'
  }
  catch (err) {
    capabilities.search = 'fail'
    errors.push(`search: ${(err as Error).message}`)
  }

  // 算 status：全 ok=healthy，全 fail=unhealthy，部分=degraded
  const values = Object.values(capabilities)
  const failCount = values.filter(s => s === 'fail').length
  const status: HealthStatus
    = failCount === 0 ? 'healthy'
      : failCount === values.length ? 'unhealthy'
        : 'degraded'

  return {
    siteId: site.id,
    status,
    latencyMs: Date.now() - t0,
    categoryCount,
    error: errors.length > 0 ? errors.join(' | ') : undefined,
    capabilities,
    checkedAt: Date.now(),
  }
}
```

**关键变化（对比 P0）**：
- 每能力独立 try/catch，互不影响（list 挂不影响 search 测）
- 整体不再外层 try/catch；`createAdapter` 失败单独兜底（adapter 都建不出来 → unhealthy）
- 固定关键词「测试」——通用、对所有 video adapter 合法；后续若发现某源搜中文异常可调

## 5. dotClassFor / summarizeTestResult 改动（纯函数，TDD）

```ts
// src/utils/site-health/format.ts
export function dotClassFor(
  siteId: string,
  results: Record<string, SiteHealth>,
): 'dot-healthy' | 'dot-degraded' | 'dot-unhealthy' | 'dot-unknown' {
  const r = results[siteId]
  if (!r) return 'dot-unknown'
  if (Date.now() - r.checkedAt > STALE_MS) return 'dot-unknown'
  if (r.status === 'healthy') return 'dot-healthy'
  if (r.status === 'degraded') return 'dot-degraded'   // 新增
  return 'dot-unhealthy'
}

export function summarizeTestResult(r: SiteHealth): string {
  if (r.status === 'healthy')
    return `健康 (${r.latencyMs ?? 0}ms · ${r.categoryCount ?? 0} 分类)`
  if (r.status === 'degraded') {                        // 新增
    const fails = r.capabilities
      ? Object.entries(r.capabilities).filter(([, s]) => s === 'fail').map(([k]) => k)
      : []
    return `部分异常 (${fails.join('/') || '未知'})`
  }
  if (r.status === 'unhealthy')
    return `失败: ${r.error ?? '未知错误'}`
  return ''
}
```

## 6. UI 改动（pages/my/index.vue）

popover 加 `degraded` 分支 + capabilities 分项 + 黄色样式。

**template**（在现有 healthy / unhealthy 的 `v-if/v-else-if` 链中间插 degraded 分支）：

```html
<view v-if="dotPopoverContent.status === 'healthy'" class="health-row health-ok">...</view>
<view v-else-if="dotPopoverContent.status === 'degraded'" class="health-row health-warn">
  <text class="health-status">部分能力异常</text>
  <view v-if="dotPopoverContent.capabilities" class="health-caps">
    <text :class="dotPopoverContent.capabilities.list === 'fail' ? 'cap-fail' : 'cap-ok'">
      列表 {{ dotPopoverContent.capabilities.list === 'fail' ? '✗' : '✓' }}
    </text>
    <text :class="dotPopoverContent.capabilities.search === 'fail' ? 'cap-fail' : 'cap-ok'">
      搜索 {{ dotPopoverContent.capabilities.search === 'fail' ? '✗' : '✓' }}
    </text>
  </view>
</view>
<view v-else-if="dotPopoverContent.status === 'unhealthy'" class="health-row health-bad">...</view>
```

**CSS**（新增）：

```css
.dot-degraded { background: #ffa726; }        /* 黄/橙，区别于绿/红/灰 */
.health-warn .health-status { color: #ffa726; }
.health-caps { display: flex; gap: 12rpx; margin-top: 4rpx; }
.cap-ok { color: #4caf50; }
.cap-fail { color: #f44336; }
```

## 7. 向后兼容检查

| 消费点 | 处理 |
|---|---|
| `dotClassFor`（format.ts） | §5 显式加 `dot-degraded` 分支 ✓ |
| `summarizeTestResult`（format.ts，source-edit 用） | §5 显式加 degraded 文案 ✓ |
| `pages/my/index.vue` popover | §6 在 v-if 链插 degraded 分支（**不能漏**，否则 degraded 会掉进 unhealthy 分支） |
| `pages-sub/source-edit/index.vue` | 用 `summarizeTestResult`，自动跟随 ✓ |
| 老 `SiteHealth` 记录（无 capabilities） | `dotClassFor` 照常（status 仍是老 healthy/unhealthy）；popover capabilities 区域 `v-if` 保护 ✓ |

## 8. 验证

| 用例 | 期望 |
|---|---|
| list + search 都 ok | healthy 绿，popover 显示延迟 + 分类 |
| list ok + search fail | **degraded 黄**，popover 标「搜索 ✗」 |
| list fail + search ok | **degraded 黄**，popover 标「列表 ✗」 |
| list + search 全 fail | unhealthy 红 |
| `createAdapter` 抛错 | unhealthy 红，error「adapter 创建失败」 |
| 老 store 记录（无 capabilities） | `dotClassFor` 正常，UI 不崩 |

**测试**（`format.test.ts` 扩展，纯函数 TDD）：
- `dotClassFor` 加 degraded → `dot-degraded` 的 case
- `summarizeTestResult` 加 degraded 文案的 case

**运行时验证**：手动改坏 `bilibili.ts::search` 的 URL → 重启 → bilibili 源色点应变**黄**（list ok + search fail = degraded）。

## 9. 风险与取舍

| 风险 | 应对 |
|---|---|
| search 接口不稳 → degraded 黄色泛滥 | 思路 A 接受此风险；观察后给 search 加「连续 N 次失败才标 fail」容错（独立后续工作） |
| 启动每源从 1 次请求（P0）变 2 次（list + search） | 后台 concurrency=2，仍不阻塞首屏；可接受 |
| 固定关键词「测试」对某源异常 | 极少见；若发现可改为 adapter 自声明探测词（但那又回到 P0 讨论过的"adapter 加方法"方向，YAGNI） |
| degraded 状态被老代码误判为 unhealthy | §7 已逐一检查消费点，均显式处理 |

## 10. 实施清单

- [ ] `src/types/site-health.ts`：`HealthStatus` 加 `'degraded'`；`SiteHealth` 加 `capabilities`；新增 `CapabilityStatus`
- [ ] `src/utils/site-health/format.ts`：`dotClassFor` 加 `'dot-degraded'` 返回；`summarizeTestResult` 加 degraded 分支
- [ ] `src/utils/site-health/__tests__/format.test.ts`：补 degraded 的 `dotClassFor` + `summarizeTestResult` 测试 case
- [ ] `src/composables/useSiteHealth.ts`：`runCheck` 重构为能力级探测（list + search 独立 try/catch + createAdapter 兜底）
- [ ] `src/pages/my/index.vue`：popover 加 degraded 分支 + capabilities 分项 + 黄色 CSS
- [ ] 验证：手动改坏 bilibili 的 search URL，重启后色点变黄 + popover 标「搜索 ✗」
