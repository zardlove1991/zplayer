# 番剧 OP/ED 自动跳过（AniSkip）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **2026-08-29 勘误**（真机验证全链失败后订正，以 spec 为准）：① 解析链为 **AniList 直查优先、失败走 TMDB**（原「TMDB → AniList」会让被墙的 TMDB 烧光 15s 安全网）；② AniSkip 端点是 **`/v2/`**（原 `/api/v2/` 是 404）且必须带 **`episodeLength=0`**（必填，0=不过滤，传真实时长会被严格过滤）；③ desktop 对 anilist.co / aniskip.com **不注入浏览器 UA/Referer**（Cloudflare 对 UA 与 TLS 指纹不符的请求回 403）。

**Goal:** 中文片名自动解析（AniList 直查优先，失败走 TMDB → AniSkip）得到每集 OP/ED 精确区间，自动跳过片头片尾；失败静默降级到显式行为记录 / 全局默认值。

**Architecture:** shared 层新增解析链（aniskip / resolve / plan 纯函数 + useIntroSkip 协调），intro-skip store 重定义为集级区间模型（零迁移：`3805fa4` 的 drift bug 使 store 无存量数据）；desktop Player.vue 删除隐式学习 bug 代码、改消费统一区间模型；Settings.vue 加 base URL 配置与数据管理。desktop only。

**Tech Stack:** Vue 3 `<script setup>` + Pinia (persist) + Vitest；HTTP 走 shared `http()`/`proxyUrl()`（`packages/shared/src/core`，desktop 由 FetchHttpClient 承载走系统代理）。

**Spec:** `docs/superpowers/specs/2026-08-28-aniskip-intro-skip-design.md`（API 规格、决策记录、验收清单见 spec）

---

## 前置说明（执行前必读）

1. **代码由你自己写**，本计划按 TDD 步骤给出完整代码，逐任务提交（commit 消息中文）。
2. **中间态编译策略**：Task 1-2 会改 `normalizeTitle` 签名与 store 结构，旧 `useIntroSkip.ts` 在 Task 2 内先适配成薄壳保持编译绿；完整版在 Task 7。`build:shared`（vue-tsc）在 Task 2 后到 Task 7 前不要求跑，vitest 不做全量类型检查不受影响。
3. **v1 resolve 只传片名**：Player.vue 路由 query 无 `year/type/vod_en`（只有 id/name/pic/flag/index/urls），`resolveMalIdForTitle` 的 `year/type/originName` 留可选参数、v1 不传；将来详情页补 query 即可启用。
4. **`recordBehavior` 部分更新语义**（对 spec 的细化修正）：点片头按钮只更新 head、点片尾只更新 tail，避免"先学片尾后点片头把 tail 清零"。
5. 所有命令从仓库根目录 `/Users/songyu/wlsk/zplayer` 执行；shared 单测用 `pnpm --filter @zplayer/shared exec vitest run <文件>`。

---

### Task 1: `title-normalize.ts` 季提取重构

**Files:**
- Modify: `packages/shared/src/video/utils/title-normalize.ts`（全量替换）
- Modify: `packages/shared/src/video/stores/intro-skip.ts`（仅 `normalizeTitle` 调用点，Task 2 会整体重写，此处不动）
- Test: `packages/shared/src/video/__tests__/intro-skip-normalize.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

```ts
// packages/shared/src/video/__tests__/intro-skip-normalize.test.ts
import { describe, expect, it } from 'vitest'
import { normalizeTitle } from '../utils/title-normalize'

describe('normalizeTitle 季提取（spec §4.2）', () => {
  it('阿拉伯数字季', () => {
    expect(normalizeTitle('进击的巨人 第2季')).toEqual({ title: '进击的巨人', season: 2, id: '进击的巨人|s2' })
  })

  it('中文数字季（含十位）', () => {
    expect(normalizeTitle('进击的巨人 第二季').season).toBe(2)
    expect(normalizeTitle('某番 第十二季').season).toBe(12)
    expect(normalizeTitle('某番 第二十三季').season).toBe(23)
  })

  it('英文 Season', () => {
    expect(normalizeTitle('One Piece Season 3').season).toBe(3)
    expect(normalizeTitle('One Piece Season 3').title).toBe('one piece')
  })

  it('无季号默认 s1', () => {
    expect(normalizeTitle('咒术回战')).toEqual({ title: '咒术回战', season: 1, id: '咒术回战|s1' })
  })

  it('独立标题续作提取不到季号 → s1（malId 保险丝兜底）', () => {
    expect(normalizeTitle('进击的巨人 Final Season').season).toBe(1)
  })

  it('集数噪声剥离不影响季', () => {
    const r = normalizeTitle('名侦探柯南 第1048集')
    expect(r.title).toBe('名侦探柯南')
    expect(r.season).toBe(1)
  })

  it('S01E01 剥离且不误提季', () => {
    const r = normalizeTitle('某剧 S01E01')
    expect(r.title).toBe('某剧')
    expect(r.season).toBe(1)
  })

  it('「国语」独立词 + 更新至N集 + 折叠小写', () => {
    expect(normalizeTitle('咒术回战 国语').id).toBe('咒术回战|s1')
    expect(normalizeTitle('斗罗大陆 更新至100集').title).toBe('斗罗大陆')
    expect(normalizeTitle('  某   剧  ').title).toBe('某 剧')
  })

  it('空输入', () => {
    expect(normalizeTitle('')).toEqual({ title: '', season: 1, id: '' })
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/intro-skip-normalize.test.ts
```

预期：FAIL（当前 `normalizeTitle` 返回 string，`toEqual` 对象断言不匹配）。

- [ ] **Step 3: 全量替换实现**

```ts
// packages/shared/src/video/utils/title-normalize.ts
// 片名归一化：剥 CMS 噪声（集数/画质/配音/方括号），提取季号，输出 store key。
// 「进击的巨人 第二季」→ { title: '进击的巨人', season: 2, id: '进击的巨人|s2' }
// 季提取不到（独立标题续作如「Final Season」）按 s1 处理，跨季污染由 malId 保险丝兜底（spec §4.2）。

export interface NormalizedTitle {
  /** 去噪后的主标题（折叠空白、小写） */
  title: string
  /** 季号，默认 1 */
  season: number
  /** store key：`title|sN` */
  id: string
}

const CN_DIGITS: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

/** 解析 1~99 中文数字（十一 → 11，二十三 → 23）。 */
function parseCnNumber(s: string): number | null {
  if (s === '十') return 10
  const m = s.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/)
  if (m) return (m[1] ? CN_DIGITS[m[1]] : 1) * 10 + (m[2] ? CN_DIGITS[m[2]] : 0)
  if (/^[一二三四五六七八九]$/.test(s)) return CN_DIGITS[s]
  return null
}

export function normalizeTitle(raw: string): NormalizedTitle {
  let s = (raw ?? '').trim()
  let season = 1

  // 季号提取（在剥离之前，从原始标题提取）
  const mArabic = s.match(/第\s*(\d{1,2})\s*季/)
  const mCn = s.match(/第\s*([一二三四五六七八九十]{1,3})\s*季/)
  const mEn = s.match(/Season\s*(\d{1,2})/i)
  if (mArabic) season = Number(mArabic[1])
  else if (mCn) season = parseCnNumber(mCn[1]) ?? 1
  else if (mEn) season = Number(mEn[1])

  // 集数：第1集 / 12话全 / 更新至10集 / Episode 1 / S01E01
  s = s.replace(/第\s*\d+\s*集/g, '')
  s = s.replace(/\d+\s*话\s*全?/g, '')
  s = s.replace(/更新至\s*\d+\s*集/g, '')
  s = s.replace(/Episode\s*\d+/gi, '')
  s = s.replace(/S\d{1,2}E\d{1,2}/gi, '')
  // 季片段删除（提取完成后）
  s = s.replace(/第\s*\d{1,2}\s*季/g, '')
  s = s.replace(/第\s*[一二三四五六七八九十]{1,3}\s*季/g, '')
  s = s.replace(/Season\s*\d{1,2}/gi, '')
  // 画质/配音/介质后缀（方括号包裹）
  s = s.replace(/[\[【](?:国语|粤语|日语|中英双字|中字|高清|标清|1080P|720P|蓝光|WEB-DL|HDRip)[\]】]/gi, '')
  // 画质/配音/介质后缀（独立词）。\b 对中文不生效，故用环视。
  s = s.replace(/(^|\s)(?:国语|粤语|日语|中英双字|中字|高清|标清|1080P|720P|蓝光|WEB-DL|HDRip)(?=\s|$)/gi, '$1')
  // 括号内容（保留最外层主标题）
  s = s.replace(/[（(][^）)]*[）)]/g, '')
  s = s.replace(/[\[【][^\]】]*[\]】]/g, '')
  // 折叠空白 + 小写
  s = s.replace(/\s+/g, ' ').trim().toLowerCase()

  return { title: s, season, id: s ? `${s}|s${season}` : '' }
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/intro-skip-normalize.test.ts
```

预期：PASS（9 用例）。

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/video/utils/title-normalize.ts packages/shared/src/video/__tests__/intro-skip-normalize.test.ts
git commit -m "重构(intro-skip): normalizeTitle 季提取，store key 含季号"
```

---

### Task 2: intro-skip store 重定义 + useIntroSkip 薄壳适配

**Files:**
- Modify: `packages/shared/src/video/stores/intro-skip.ts`（全量替换）
- Modify: `packages/shared/src/video/intro-skip/useIntroSkip.ts`（临时薄壳，Task 7 重写完整版）
- Modify: `packages/shared/src/video/intro-skip/index.ts`（导出类型同步）
- Test: `packages/shared/src/video/__tests__/intro-skip-store.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

```ts
// packages/shared/src/video/__tests__/intro-skip-store.test.ts
import { beforeEach, describe, expect, it } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useIntroSkipStore } from '../stores/intro-skip'

describe('intro-skip store（spec §4.2）', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('setAniskip 新建条目并惰性按集写入', () => {
    const s = useIntroSkipStore()
    const ok = s.setAniskip('咒术回战|s1', 40748, 1, { op: { start: 0, end: 90 }, fetchedAt: 1 })
    expect(ok).toBe(true)
    s.setAniskip('咒术回战|s1', 40748, 2, { ed: { start: 1300, end: 1390 }, fetchedAt: 2 })
    const item = s.getSkip('咒术回战|s1')!
    expect(item.malId).toBe(40748)
    expect(item.episodes![1].op).toEqual({ start: 0, end: 90 })
    expect(item.episodes![2].op).toBeUndefined()
    expect(item.episodes![2].ed).toEqual({ start: 1300, end: 1390 })
  })

  it('malId 保险丝：同 key 不同 malId 拒绝覆盖', () => {
    const s = useIntroSkipStore()
    s.setAniskip('进击的巨人|s1', 16498, 1, { op: { start: 0, end: 90 }, fetchedAt: 1 })
    const ok = s.setAniskip('进击的巨人|s1', 99999, 1, { op: { start: 0, end: 60 }, fetchedAt: 2 })
    expect(ok).toBe(false)
    // 先到数据保留
    expect(s.getSkip('进击的巨人|s1')!.malId).toBe(16498)
    expect(s.getSkip('进击的巨人|s1')!.episodes![1].op!.end).toBe(90)
  })

  it('malId 一致时正常覆盖集数据', () => {
    const s = useIntroSkipStore()
    s.setAniskip('a|s1', 1, 1, { fetchedAt: 1 })
    const ok = s.setAniskip('a|s1', 1, 1, { op: { start: 0, end: 88 }, fetchedAt: 2 })
    expect(ok).toBe(true)
    expect(s.getSkip('a|s1')!.episodes![1].op!.end).toBe(88)
  })

  it('setBehavior 部分更新：只学片尾不清 head，只学片头不清 tail', () => {
    const s = useIntroSkipStore()
    s.setBehavior('b|s1', 85)                       // 点片头按钮
    s.setBehavior('b|s1', undefined, 500)           // 之后点片尾按钮
    const item = s.getSkip('b|s1')!
    expect(item.head).toBe(85)
    expect(item.tail).toBe(500)
  })

  it('removeSkip / clearSkips', () => {
    const s = useIntroSkipStore()
    s.setBehavior('c|s1', 90)
    s.removeSkip('c|s1')
    expect(s.getSkip('c|s1')).toBeNull()
    s.setBehavior('d|s1', 90)
    s.clearSkips()
    expect(s.items).toHaveLength(0)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/intro-skip-store.test.ts
```

预期：FAIL（`setAniskip` 不存在、`setBehavior` 签名不同）。

- [ ] **Step 3: 全量替换 store**

```ts
// packages/shared/src/video/stores/intro-skip.ts
import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface SkipInterval {
  start: number
  end: number
}

export interface EpisodeSkipData {
  op?: SkipInterval
  ed?: SkipInterval
  /** 空区间（found:false）也记录，同集不重查（spec §4.6） */
  fetchedAt: number
}

export interface IntroSkipItem {
  /** 归一化片名含季：「进击的巨人 第二季」→ 进击的巨人|s2 */
  id: string
  /** MAL 条目 ID（取自 AniList Media.idMal；behavior-only 条目无此字段） */
  malId?: number
  /** AniSkip 集级区间，按集惰性填充 */
  episodes?: Record<number, EpisodeSkipData>
  /** behavior 显式记录（番级粗粒度，秒） */
  head?: number
  tail?: number
  updatedAt: number
}

export const useIntroSkipStore = defineStore('intro-skip', () => {
  const items = ref<IntroSkipItem[]>([])

  function getSkip(id: string): IntroSkipItem | null {
    return items.value.find(s => s.id === id) ?? null
  }

  /**
   * 写入 AniSkip 解析结果。
   * malId 保险丝：同 key 解析出不同 malId → 拒绝覆盖（跨季误折叠防护，spec §4.2）。
   * 返回是否写入成功。
   */
  function setAniskip(id: string, malId: number, episode: number, data: EpisodeSkipData): boolean {
    const existing = items.value.find(s => s.id === id)
    const now = Date.now()
    if (existing) {
      if (existing.malId != null && existing.malId !== malId) {
        console.warn(`[intro-skip] malId 保险丝触发: ${id} 已缓存 ${existing.malId}，拒绝覆盖为 ${malId}`)
        return false
      }
      existing.malId = malId
      existing.episodes = existing.episodes || {}
      existing.episodes[episode] = data
      existing.updatedAt = now
      return true
    }
    items.value.push({ id, malId, episodes: { [episode]: data }, updatedAt: now })
    return true
  }

  /**
   * behavior 显式记录：部分更新语义——只更新传入字段
   * （先学片尾再点片头不会清掉 tail，spec 决策 #9 细化）。
   */
  function setBehavior(id: string, head?: number, tail?: number): void {
    const existing = items.value.find(s => s.id === id)
    const now = Date.now()
    if (existing) {
      if (head != null) existing.head = head
      if (tail != null) existing.tail = tail
      existing.updatedAt = now
    } else {
      items.value.push({
        id,
        ...(head != null ? { head } : {}),
        ...(tail != null ? { tail } : {}),
        updatedAt: now,
      })
    }
  }

  function removeSkip(id: string) {
    const idx = items.value.findIndex(s => s.id === id)
    if (idx !== -1) items.value.splice(idx, 1)
  }

  function clearSkips() {
    items.value = []
  }

  return { items, getSkip, setAniskip, setBehavior, removeSkip, clearSkips }
}, {
  persist: true,
})
```

- [ ] **Step 4: useIntroSkip 薄壳（保持 Player.vue 编译，Task 7 重写）**

```ts
// packages/shared/src/video/intro-skip/useIntroSkip.ts
// 中间态薄壳：仅保持旧调用方（desktop Player.vue）编译通过，Task 7 重写为完整版。
import { useIntroSkipStore } from '../stores/intro-skip'
import { normalizeTitle } from '../utils/title-normalize'

export interface SkipPlan {
  head: number
  tail: number
}

export function useIntroSkip() {
  const store = useIntroSkipStore()

  function getCached(filmName: string): SkipPlan | null {
    const { id } = normalizeTitle(filmName)
    if (!id) return null
    const item = store.getSkip(id)
    if (!item || (item.head == null && item.tail == null)) return null
    return { head: item.head ?? 0, tail: item.tail ?? 0 }
  }

  function recordBehavior(filmName: string, head?: number, tail?: number) {
    const { id } = normalizeTitle(filmName)
    if (!id) return
    store.setBehavior(id, head, tail)
  }

  return { getCached, recordBehavior, store }
}
```

- [ ] **Step 5: 同步 index.ts 导出**

```ts
// packages/shared/src/video/intro-skip/index.ts
export * from './useIntroSkip'
export { useIntroSkipStore } from '../stores/intro-skip'
export type { IntroSkipItem, EpisodeSkipData, SkipInterval } from '../stores/intro-skip'
```

- [ ] **Step 6: 跑测试（本文件 + 全量防回归）**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/intro-skip-store.test.ts
pnpm --filter @zplayer/shared test
```

预期：本文件 5 用例 PASS；全量 527+ PASS（sync 的 `ITEM_KEYS['intro-skip'] = s => s.id` / `ITEM_TS = s => s.updatedAt` 字段在新模型里未变，无需改 sync）。

- [ ] **Step 7: Commit**

```bash
git add packages/shared/src/video/stores/intro-skip.ts packages/shared/src/video/intro-skip/useIntroSkip.ts packages/shared/src/video/intro-skip/index.ts packages/shared/src/video/__tests__/intro-skip-store.test.ts
git commit -m "重构(intro-skip): store 集级区间模型 + malId 保险丝 + behavior 部分更新"
```

---

### Task 3: `plan.ts` 统一区间模型纯函数

**Files:**
- Create: `packages/shared/src/video/intro-skip/plan.ts`
- Test: `packages/shared/src/video/__tests__/intro-skip-plan.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

```ts
// packages/shared/src/video/__tests__/intro-skip-plan.test.ts
import { describe, expect, it } from 'vitest'
import { buildSkipPlan } from '../intro-skip/plan'
import type { IntroSkipItem } from '../stores/intro-skip'

const defaults = { skipHeadSeconds: 90, skipEndSeconds: 90 }

describe('buildSkipPlan 三级降级（spec §4.3 统一区间模型）', () => {
  it('aniskip 集级区间优先', () => {
    const item: IntroSkipItem = {
      id: 'a|s1', malId: 1,
      episodes: { 1: { op: { start: 5, end: 95 }, ed: { start: 1300, end: 1390 }, fetchedAt: 1 } },
      head: 50, tail: 30, updatedAt: 1,
    }
    expect(buildSkipPlan(item, 1, 1420, defaults)).toEqual({
      op: { start: 5, end: 95 },
      ed: { start: 1300, end: 1390 },
      source: 'aniskip',
    })
  })

  it('aniskip 有本集空区间（found:false 落档）时降级 behavior', () => {
    const item: IntroSkipItem = {
      id: 'b|s1', malId: 1,
      episodes: { 1: { fetchedAt: 1 } },
      head: 85, tail: 500, updatedAt: 1,
    }
    const plan = buildSkipPlan(item, 1, 1400, defaults)
    expect(plan.source).toBe('behavior')
    expect(plan.op).toEqual({ start: 0, end: 85 })
    expect(plan.ed).toEqual({ start: 900, end: 1400 })
  })

  it('无逐片数据时用全局默认值', () => {
    const plan = buildSkipPlan(null, 1, 1400, defaults)
    expect(plan.source).toBe('default')
    expect(plan.op).toEqual({ start: 0, end: 90 })
    expect(plan.ed).toEqual({ start: 1310, end: 1400 })
  })

  it('duration 未知时不出 ed 区间', () => {
    const item: IntroSkipItem = { id: 'c|s1', head: 85, tail: 500, updatedAt: 1 }
    const plan = buildSkipPlan(item, 1, 0, defaults)
    expect(plan.op).toEqual({ start: 0, end: 85 })
    expect(plan.ed).toBeUndefined()
  })

  it('behavior 只学片头时 ed 缺省；head=0 视为无片头', () => {
    const onlyHead: IntroSkipItem = { id: 'd|s1', head: 88, updatedAt: 1 }
    expect(buildSkipPlan(onlyHead, 1, 1400, defaults)!.ed).toBeUndefined()
    const zeroHead: IntroSkipItem = { id: 'e|s1', head: 0, tail: 90, updatedAt: 1 }
    expect(buildSkipPlan(zeroHead, 1, 1400, defaults)!.op).toBeUndefined()
  })

  it('全部无数据 → source null', () => {
    expect(buildSkipPlan(null, 1, 1400, { skipHeadSeconds: 0, skipEndSeconds: 0 })).toEqual({ source: null })
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/intro-skip-plan.test.ts
```

预期：FAIL（模块不存在）。

- [ ] **Step 3: 实现**

```ts
// packages/shared/src/video/intro-skip/plan.ts
// 统一区间模型：三种数据源全部转成区间，起播 seek 与播放中区间检测共用（spec §4.3）。
import type { IntroSkipItem, SkipInterval } from '../stores/intro-skip'

export type SkipPlanSource = 'aniskip' | 'behavior' | 'default' | null

export interface IntroSkipPlan {
  /** OP 区间；进入区间 → seek 到 op.end（起播点在区间内时直接起播于 op.end） */
  op?: SkipInterval
  /** ED 区间；进入区间 → 切集/暂停（对应现有 outroStartTime = ed.start） */
  ed?: SkipInterval
  source: SkipPlanSource
}

export interface SkipDefaults {
  skipHeadSeconds: number
  skipEndSeconds: number
}

/** 三级降级：aniskip 集级 > behavior 番级 > 全局默认值。 */
export function buildSkipPlan(
  item: IntroSkipItem | null,
  episode: number,
  duration: number,
  defaults: SkipDefaults,
): IntroSkipPlan {
  const finiteDuration = Number.isFinite(duration) && duration > 0 ? duration : 0

  // 1. aniskip 集级区间（空区间 fetchedAt-only 不算命中 → 降级）
  const ep = item?.episodes?.[episode]
  if (ep && (ep.op || ep.ed)) {
    return { op: ep.op, ed: ep.ed, source: 'aniskip' }
  }

  // 2. behavior 番级 → 区间转换
  if (item && ((item.head != null && item.head > 0) || (item.tail != null && item.tail > 0))) {
    const op = item.head != null && item.head > 0 ? { start: 0, end: item.head } : undefined
    const ed = item.tail != null && item.tail > 0 && finiteDuration > 0
      ? { start: Math.max(0, finiteDuration - item.tail), end: finiteDuration }
      : undefined
    if (op || ed) return { op, ed, source: 'behavior' }
  }

  // 3. 全局默认值
  if (defaults.skipHeadSeconds > 0 || defaults.skipEndSeconds > 0) {
    const op = defaults.skipHeadSeconds > 0 ? { start: 0, end: defaults.skipHeadSeconds } : undefined
    const ed = defaults.skipEndSeconds > 0 && finiteDuration > 0
      ? { start: Math.max(0, finiteDuration - defaults.skipEndSeconds), end: finiteDuration }
      : undefined
    if (op || ed) return { op, ed, source: 'default' }
  }

  return { source: null }
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/intro-skip-plan.test.ts
```

预期：PASS（6 用例）。

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/video/intro-skip/plan.ts packages/shared/src/video/__tests__/intro-skip-plan.test.ts
git commit -m "feat(intro-skip): buildSkipPlan 统一区间模型（三级降级）"
```

---

### Task 4: `aniskip.ts` 响应解析

**Files:**
- Create: `packages/shared/src/video/intro-skip/aniskip.ts`
- Test: `packages/shared/src/video/__tests__/aniskip-parse.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

```ts
// packages/shared/src/video/__tests__/aniskip-parse.test.ts
import { describe, expect, it } from 'vitest'
import { buildAniskipUrl, parseAniskipResponse } from '../intro-skip/aniskip'

describe('parseAniskipResponse（spec §4.1 ③）', () => {
  it('正常响应：op/ed 各取一条', () => {
    const r = parseAniskipResponse({
      found: true,
      results: [
        { interval: { startTime: 0, endTime: 89.95 }, skipType: 'op', voteCount: 10 },
        { interval: { startTime: 1305.2, endTime: 1395.1 }, skipType: 'ed', voteCount: 20 },
        { interval: { startTime: 100, endTime: 130 }, skipType: 'recap', voteCount: 99 },
      ],
    })!
    expect(r.op).toEqual({ start: 0, end: 89.95 })
    expect(r.ed).toEqual({ start: 1305.2, end: 1395.1 })
    expect(typeof r.fetchedAt).toBe('number')
  })

  it('同 type 多条取 voteCount 最高（缺失当 0）', () => {
    const r = parseAniskipResponse({
      found: true,
      results: [
        { interval: { startTime: 0, endTime: 80 }, skipType: 'op', voteCount: 5 },
        { interval: { startTime: 0, endTime: 90 }, skipType: 'op', voteCount: 50 },
        { interval: { startTime: 0, endTime: 85 }, skipType: 'op' },
      ],
    })!
    expect(r.op!.end).toBe(90)
  })

  it('过滤 mixed-op/mixed-ed，区间非法丢弃', () => {
    const r = parseAniskipResponse({
      found: true,
      results: [
        { interval: { startTime: 0, endTime: 90 }, skipType: 'mixed-op', voteCount: 1 },
        { interval: { startTime: 90, endTime: 10 }, skipType: 'op', voteCount: 1 },
        { interval: { startTime: -5, endTime: 90 }, skipType: 'ed', voteCount: 1 },
      ],
    })
    expect(r).toBeNull()
  })

  it('found:false / 空 results / 坏结构 → null', () => {
    expect(parseAniskipResponse({ found: false, results: [] })).toBeNull()
    expect(parseAniskipResponse({ found: true, results: [] })).toBeNull()
    expect(parseAniskipResponse(null)).toBeNull()
  })

  it('只有 ed 也算命中', () => {
    const r = parseAniskipResponse({
      found: true,
      results: [{ interval: { startTime: 1300, endTime: 1390 }, skipType: 'ed', voteCount: 3 }],
    })!
    expect(r.op).toBeUndefined()
    expect(r.ed!.start).toBe(1300)
  })
})

describe('buildAniskipUrl', () => {
  it('拼装 types 参数 + 去尾部斜杠', () => {
    // 2026-08-29 勘误：官方端点 /v2/（/api/v2/ 是 404）+ episodeLength=0 必填
    expect(buildAniskipUrl('https://api.aniskip.com/', 40748, 3))
      .toBe('https://api.aniskip.com/v2/skip-times/40748/3?types=op&types=ed&episodeLength=0')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/aniskip-parse.test.ts
```

预期：FAIL（模块不存在）。

- [ ] **Step 3: 实现**

```ts
// packages/shared/src/video/intro-skip/aniskip.ts
// AniSkip v2 API：URL 拼装 + 响应解析（纯函数，无 IO）。
// 请求本体在 useIntroSkip.fetchIntervals（要走 http() 注入与配置）。
import type { EpisodeSkipData, SkipInterval } from '../stores/intro-skip'

export interface AniskipRawResult {
  interval?: { startTime?: number; endTime?: number }
  skipType?: string
  voteCount?: number
}

export interface AniskipResponse {
  found?: boolean
  results?: AniskipRawResult[]
}

/** v1 只消费 op/ed；recap/mixed-* 忽略（spec §2 非目标）。 */
function pickInterval(res: AniskipResponse, type: string): SkipInterval | undefined {
  const candidates = (res.results || []).filter((r) => {
    if (r.skipType !== type || !r.interval) return false
    const { startTime: s, endTime: e } = r.interval
    return Number.isFinite(s) && Number.isFinite(e) && (s as number) >= 0 && (e as number) > (s as number)
  })
  if (!candidates.length) return undefined
  candidates.sort((a, b) => (b.voteCount ?? 0) - (a.voteCount ?? 0))
  const i = candidates[0].interval!
  return { start: i.startTime as number, end: i.endTime as number }
}

/** 响应 → 本集区间数据；无有效数据返回 null。 */
export function parseAniskipResponse(res: AniskipResponse | null | undefined): EpisodeSkipData | null {
  if (!res || res.found !== true || !Array.isArray(res.results)) return null
  const op = pickInterval(res, 'op')
  const ed = pickInterval(res, 'ed')
  if (!op && !ed) return null
  return { op, ed, fetchedAt: Date.now() }
}

export function buildAniskipUrl(baseUrl: string, malId: number, episode: number): string {
  const base = baseUrl.replace(/\/+$/, '')
  // 2026-08-29 勘误：官方端点 /v2/；episodeLength 必填，0 = 不过滤（传真实时长会被严格过滤）
  return `${base}/v2/skip-times/${malId}/${episode}?types=op&types=ed&episodeLength=0`
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/aniskip-parse.test.ts
```

预期：PASS（6 用例）。

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/video/intro-skip/aniskip.ts packages/shared/src/video/__tests__/aniskip-parse.test.ts
git commit -m "feat(intro-skip): AniSkip 响应解析与 URL 拼装"
```

---

### Task 5: `resolve.ts` AniList 查询 + 季对齐走链

**Files:**
- Create: `packages/shared/src/video/intro-skip/resolve.ts`
- Test: `packages/shared/src/video/__tests__/intro-skip-resolve.test.ts`（新建）

**实现要点（spec §4.1 ②）**：AniList 每层 `relations` 只含直接邻居，走链是**迭代查询**（回溯+前进每步一次请求）；`PREQUEL` 回溯到链头保证独立标题续作（直接命中非 S1）季位正确；分叉取第一条 TV 边。

- [ ] **Step 1: 写失败测试**

```ts
// packages/shared/src/video/__tests__/intro-skip-resolve.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

const mocks = vi.hoisted(() => ({
  http: vi.fn(),
  proxyUrl: vi.fn((u: string) => u),
}))

vi.mock('../../core', () => ({
  http: mocks.http,
  proxyUrl: mocks.proxyUrl,
}))

vi.mock('../tmdb', () => ({
  isTmdbApiKey: vi.fn(() => false),
  tmdbSearch: vi.fn(async () => null),
}))

import { edgeTargetId, resolveSeasonMalId, resolveMalIdForTitle, type AnilistMediaNode } from '../intro-skip/resolve'
import { useSettingStore } from '../stores/setting'

function media(id: number, idMal: number | null, edges: Array<{ relationType: string; node: { id: number; format: string } }> = []): AnilistMediaNode {
  return { id, idMal, format: 'TV', relations: { edges } }
}

/** mock http：按调用序返回 GraphQL body 列表。 */
function mockSequence(bodies: Array<AnilistMediaNode | null>) {
  bodies.forEach((m, i) => {
    mocks.http.mockImplementationOnce(async () => ({
      statusCode: 200,
      data: { data: m ? { Media: m } : {} },
    }))
  })
}

describe('edgeTargetId 纯函数', () => {
  it('取第一条 TV PREQUEL 边，跳过 OVA', () => {
    const m = media(1, null, [
      { relationType: 'PREQUEL', node: { id: 9, format: 'OVA' } },
      { relationType: 'PREQUEL', node: { id: 2, format: 'TV' } },
      { relationType: 'SEQUEL', node: { id: 3, format: 'TV' } },
    ])
    expect(edgeTargetId(m, 'PREQUEL')).toBe(2)
    expect(edgeTargetId(m, 'SEQUEL')).toBe(3)
  })

  it('无边返回 null', () => {
    expect(edgeTargetId(media(1, null), 'SEQUEL')).toBeNull()
  })
})

describe('resolveSeasonMalId 季对齐走链', () => {
  beforeEach(() => {
    mocks.http.mockReset()
    mocks.proxyUrl.mockImplementation((u: string) => u)
  })

  it('targetSeason=1 直接返回命中条目 idMal', async () => {
    mockSequence([media(10, 111, [])])
    await expect(resolveSeasonMalId('進撃の巨人', 1)).resolves.toBe(111)
  })

  it('S1 命中 + SEQUEL 前进 1 步（第二季）', async () => {
    mockSequence([
      media(10, 111, [{ relationType: 'SEQUEL', node: { id: 11, format: 'TV' } }]),
      media(11, 222, []),
    ])
    await expect(resolveSeasonMalId('進撃の巨人', 2)).resolves.toBe(222)
  })

  it('独立标题续作直接命中第 2 季：PREQUEL 回溯到链头再前进', async () => {
    mockSequence([
      media(11, 222, [{ relationType: 'PREQUEL', node: { id: 10, format: 'TV' } }]), // 搜索命中 S2
      media(10, 111, [{ relationType: 'SEQUEL', node: { id: 11, format: 'TV' } }]),   // 回溯到 S1
      media(11, 222, []),                                                             // 前进回 S2
    ])
    await expect(resolveSeasonMalId('呪術廻戦 懐玉・玉折', 2)).resolves.toBe(222)
  })

  it('SEQUEL 走不到目标季 → null', async () => {
    mockSequence([media(10, 111, [])])
    await expect(resolveSeasonMalId('某番', 3)).resolves.toBeNull()
  })

  it('搜索无结果 → null', async () => {
    mockSequence([null])
    await expect(resolveSeasonMalId('不存在的番', 1)).resolves.toBeNull()
  })
})

describe('resolveMalIdForTitle 协调层', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mocks.http.mockReset()
    mocks.proxyUrl.mockImplementation((u: string) => u)
  })

  it('无 TMDB key：直接用片名走 AniList', async () => {
    useSettingStore().tmdbApiKey = ''
    mockSequence([media(10, 111, [])])
    await expect(resolveMalIdForTitle({ name: '咒术回战' }, 1)).resolves.toBe(111)
    // 第一跳是 AniList POST，无 TMDB 请求
    expect(mocks.http).toHaveBeenCalledTimes(1)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/intro-skip-resolve.test.ts
```

预期：FAIL（模块不存在）。

- [ ] **Step 3: 实现**

```ts
// packages/shared/src/video/intro-skip/resolve.ts
// 片名 → MAL ID 解析链：TMDB（拿日文原名）→ AniList（季对齐走链）。
// 全链尽力而为：任一跳失败返回 null，调用方静默降级（spec §4.1）。
import { http, proxyUrl } from '../../core'
import { isTmdbApiKey, tmdbSearch } from '../tmdb'
import { useSettingStore } from '../stores/setting'

const ANILIST_ENDPOINT = 'https://graphql.anilist.co'
/** 单次 AniList 请求超时；走链最多 ~40 跳（CHAIN_LIMIT×2），整链另有调用方 15s 安全网。 */
const ANILIST_TIMEOUT = 8_000
/** PREQUEL/SEQUEL 走链步数上限（防环/防脏数据死循环）。 */
const CHAIN_LIMIT = 20

const MEDIA_FIELDS = `
  id
  idMal
  format
  relations { edges { relationType node { id idMal format } } }
`

const SEARCH_QUERY = `query ($search: String) {
  Media(search: $search, type: ANIME, format_in: [TV, TV_SHORT, ONA]) { ${MEDIA_FIELDS} }
}`

const BY_ID_QUERY = `query ($id: Int) {
  Media(id: $id, type: ANIME) { ${MEDIA_FIELDS} }
}`

/** AniList Media 节点（只声明用到的字段）。 */
export interface AnilistMediaNode {
  id?: number
  idMal?: number | null
  format?: string | null
  relations?: { edges?: Array<{ relationType?: string | null; node?: AnilistMediaNode }> }
}

/** 纯函数：取指定关系类型的第一条 TV/TV_SHORT 边目标 id（分叉取第一条，确定性）。 */
export function edgeTargetId(media: AnilistMediaNode, relationType: 'PREQUEL' | 'SEQUEL'): number | null {
  const edge = media.relations?.edges?.find(
    e => e.relationType === relationType
      && (e.node?.format === 'TV' || e.node?.format === 'TV_SHORT')
      && typeof e.node?.id === 'number',
  )
  return edge?.node?.id ?? null
}

async function queryAnilist(query: string, variables: Record<string, unknown>): Promise<AnilistMediaNode | null> {
  const res = await http<{ data?: { Media?: AnilistMediaNode | null } }>({
    url: proxyUrl(ANILIST_ENDPOINT),
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    data: JSON.stringify({ query, variables }),
    timeout: ANILIST_TIMEOUT,
  })
  const m = res.data?.data?.Media
  return m?.id ? m : null
}

/**
 * 季对齐走链（spec §4.1 ②）：
 * 1. PREQUEL 回溯到链头（无 TV PREQUEL 的条目 = 第 1 季）→ 独立标题续作直接命中非 S1 也正确
 * 2. SEQUEL 前进 targetSeason-1 步
 * AniList 每层 relations 只含直接邻居，走一步查一次（迭代）。
 */
export async function resolveSeasonMalId(searchTitle: string, targetSeason: number): Promise<number | null> {
  let current = await queryAnilist(SEARCH_QUERY, { search: searchTitle })
  if (!current) return null

  let steps = 0
  // PREQUEL 回溯到链头
  while (steps++ < CHAIN_LIMIT) {
    const prevId = edgeTargetId(current, 'PREQUEL')
    if (prevId == null) break
    const prev = await queryAnilist(BY_ID_QUERY, { id: prevId })
    if (!prev) return null
    current = prev
  }
  // SEQUEL 前进 targetSeason-1 步
  let season = 1
  while (season < targetSeason && steps++ < CHAIN_LIMIT) {
    const nextId = edgeTargetId(current, 'SEQUEL')
    if (nextId == null) return null // 走不到目标季
    const next = await queryAnilist(BY_ID_QUERY, { id: nextId })
    if (!next) return null
    current = next
    season++
  }
  return current.idMal ?? null
}

export interface ResolveTitleInput {
  /** 去噪去季的主标题（normalizeTitle().title） */
  name: string
  year?: string
  type?: string
  originName?: string
}

/**
 * 协调层：TMDB 拿日文原名 → AniList 走链。
 * TMDB 无 key / 无结果 → 直接用 name（v1 播放页没有 vod_en，originName 留口）。
 */
export async function resolveMalIdForTitle(input: ResolveTitleInput, targetSeason: number): Promise<number | null> {
  const setting = useSettingStore()
  const apiKey = (setting.tmdbApiKey || '').trim()

  let effective = input.name
  if (isTmdbApiKey(apiKey)) {
    try {
      const hit = await tmdbSearch(apiKey, input.name, input.year, input.type, input.originName)
      if (hit?.originalTitle) effective = hit.originalTitle // 日文原名，AniList 命中率高
    } catch {
      // TMDB 失败静默，继续用中文名
    }
  }
  return resolveSeasonMalId(effective, targetSeason)
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/intro-skip-resolve.test.ts
```

预期：PASS（8 用例）。注意：此 Task 用到 `tmdbSearch` 返回值的 `originalTitle` 字段，Task 6 才加——本 Task 已 `vi.mock('../tmdb')` 所以测试先绿；Task 6 完成后真实现才有该字段。

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/video/intro-skip/resolve.ts packages/shared/src/video/__tests__/intro-skip-resolve.test.ts
git commit -m "feat(intro-skip): AniList 季对齐走链（PREQUEL 回溯 + SEQUEL 前进）"
```

---

### Task 6: `tmdb.ts` 扩展 originalTitle

**Files:**
- Modify: `packages/shared/src/video/tmdb.ts`（3 处：接口 ×2 + `pickBest` 返回）
- Test: `packages/shared/src/video/tmdb.test.ts`（现有文件追加用例）

- [ ] **Step 1: 在现有 `tmdb.test.ts` 的 `describe('tmdbSearch 多轮搜索')` 内追加用例**

```ts
  it('返回 originalTitle（original_name，供 AniList 搜索）', async () => {
    mockSearch(() => [{
      id: 142503, media_type: 'tv', name: '进击的巨人 Final Season',
      original_name: '進撃の巨人 The Final Season', first_air_date: '2020-12-07', vote_average: 8.8,
    }])
    const r = await tmdbSearch('9f5027096aa3bbd372c4bc57132190c5', '进击的巨人 Final Season')
    expect(r?.originalTitle).toBe('進撃の巨人 The Final Season')
  })
```

（`mockSearch` 是该 describe 块内已有的 helper，按 `(query, lang) => results` 签名直接用；如果现有签名不同，对齐现有用法。）

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/tmdb.test.ts
```

预期：新用例 FAIL（`originalTitle` undefined）。

- [ ] **Step 3: 改 tmdb.ts 三处**

`TmdbSearchResult` 接口（约 :59）追加字段：

```ts
export interface TmdbSearchResult {
  id: number
  mediaType: 'movie' | 'tv'
  title: string
  /** 原始语言标题（movie: original_title / tv: original_name），通常为日文原名，供 AniList 搜索 */
  originalTitle: string
  year: string
  voteAverage: number
}
```

`TmdbRawResult` 接口（约 :72）追加两个可选字段：

```ts
interface TmdbRawResult {
  id: number
  media_type?: string
  title?: string
  name?: string
  original_title?: string
  original_name?: string
  release_date?: string
  first_air_date?: string
  vote_average?: number
  poster_path?: string | null
}
```

`pickBest` 函数的 return 对象（约 :305）追加一行：

```ts
  return {
    id: best.raw.id,
    mediaType: best.raw.media_type,
    title: best.raw.title || best.raw.name || '',
    originalTitle: best.raw.original_title || best.raw.original_name || '',
    year: (best.raw.release_date || best.raw.first_air_date || '').slice(0, 4),
    voteAverage: best.raw.vote_average || 0,
  }
```

- [ ] **Step 4: 跑测试确认通过（含既有用例不回归）**

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/tmdb.test.ts
```

预期：PASS（既有 26+ 用例 + 新 1 用例）。

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/video/tmdb.ts packages/shared/src/video/tmdb.test.ts
git commit -m "feat(tmdb): 搜索结果补 originalTitle（AniSkip 解析链输入）"
```

---

### Task 7: setting 扩展 + `useIntroSkip` 完整重写

**Files:**
- Modify: `packages/shared/src/video/stores/setting.ts`（加 `aniskipBaseUrl`）
- Modify: `packages/shared/src/video/intro-skip/useIntroSkip.ts`（薄壳 → 完整版）
- Modify: `packages/shared/src/video/intro-skip/index.ts`（补导出）
- Test: 无新测试文件（逻辑均已被 Task 2-5 覆盖；此层是组装）

- [ ] **Step 1: setting store 加字段**

在 `packages/shared/src/video/stores/setting.ts` 的 state 里（`tmdbApiKey` 旁）追加：

```ts
  /** AniSkip API 地址：默认官方；留空 = 禁用在线查询（只走行为学习）；可填自建反代。 */
  const aniskipBaseUrl = ref('https://api.aniskip.com')
```

并加入 store 的 return 列表。设备级配置，**不进** WebDAV 标量同步（与 tmdbApiKey 同待遇）。

- [ ] **Step 2: 重写 useIntroSkip.ts（全量替换 Task 2 的薄壳）**

```ts
// packages/shared/src/video/intro-skip/useIntroSkip.ts
import { useIntroSkipStore } from '../stores/intro-skip'
import { normalizeTitle } from '../utils/title-normalize'
import { buildSkipPlan, type IntroSkipPlan } from './plan'
import { buildAniskipUrl, parseAniskipResponse, type AniskipResponse } from './aniskip'
import { resolveMalIdForTitle } from './resolve'
import { usePlayerStore } from '../stores/player'
import { useSettingStore } from '../stores/setting'
import { http, proxyUrl } from '../../core'

/** 整链安全网：解析链 fire-and-forget，15s 必须放弃（spec §4.1）。 */
const RESOLVE_TIMEOUT = 15_000
const ANISKIP_TIMEOUT = 8_000

/** 同一观看会话内每集只尝试一次（跨会话可重试网络抖动）。 */
const attempted = new Set<string>()

export function useIntroSkip() {
  const store = useIntroSkipStore()
  const player = usePlayerStore()
  const setting = useSettingStore()

  /** 三级降级：aniskip 集级 > behavior 番级 > 全局默认值。 */
  function getPlan(filmName: string, episode: number, duration: number): IntroSkipPlan {
    const { id } = normalizeTitle(filmName)
    if (!id) return { source: null }
    return buildSkipPlan(store.getSkip(id), episode, duration, {
      skipHeadSeconds: player.skipHeadSeconds,
      skipEndSeconds: player.skipEndSeconds,
    })
  }

  /** 该番是否已有逐片数据（决定兜底教学按钮是否显示）。 */
  function hasPerFilmData(filmName: string, episode: number): boolean {
    const { id } = normalizeTitle(filmName)
    if (!id) return false
    const item = store.getSkip(id)
    if (!item) return false
    if ((item.head != null && item.head > 0) || (item.tail != null && item.tail > 0)) return true
    return !!(item.episodes?.[episode]?.op || item.episodes?.[episode]?.ed)
  }

  /**
   * fire-and-forget 主入口：malId 缓存命中则只剩 AniSkip 一跳，否则跑完整解析链。
   * 结果写 store 持久化；任一跳失败静默返回 null（spec §4.6）。
   * 切集作废由调用方（Player.vue 用 skipSession 比对）负责，store 写入幂等无害。
   */
  async function fetchIntervals(filmName: string, episode: number): Promise<IntroSkipPlan | null> {
    const { id, title, season } = normalizeTitle(filmName)
    if (!id) return null
    const baseUrl = (setting.aniskipBaseUrl || '').trim()
    if (!baseUrl) return null // 留空 = 禁用外部查询
    const attemptKey = `${id}|ep${episode}`
    if (attempted.has(attemptKey)) return null
    attempted.add(attemptKey)

    const item = store.getSkip(id)
    if (item?.episodes?.[episode]) return null // 已有本集数据（含空区间落档）

    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        (async () => {
          let malId = item?.malId ?? null
          if (malId == null) {
            malId = await resolveMalIdForTitle({ name: title }, season)
            if (malId == null) {
              console.warn('[intro-skip] 片名解析失败（静默降级）:', filmName)
              return null
            }
          }
          const res = await http<AniskipResponse>({
            url: proxyUrl(buildAniskipUrl(baseUrl, malId, episode)),
            method: 'GET',
            timeout: ANISKIP_TIMEOUT,
          })
          const data = parseAniskipResponse(res.data)
          store.setAniskip(id, malId, episode, data ?? { fetchedAt: Date.now() })
          if (!data) return null
          return { op: data.op, ed: data.ed, source: 'aniskip' as const }
        })(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => {
            console.warn('[intro-skip] 解析链 15s 超时，放弃')
            resolve(null)
          }, RESOLVE_TIMEOUT)
        }),
      ])
    } catch (e) {
      console.warn('[intro-skip] 查询失败（静默降级）:', e)
      return null
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** behavior 显式记录：只更新传入字段（先学片尾再点片头不清 tail）。 */
  function recordBehavior(filmName: string, head?: number, tail?: number) {
    const { id } = normalizeTitle(filmName)
    if (!id) return
    store.setBehavior(id, head, tail)
  }

  return { getPlan, hasPerFilmData, fetchIntervals, recordBehavior, store }
}
```

- [ ] **Step 3: index.ts 补导出**

```ts
// packages/shared/src/video/intro-skip/index.ts
export * from './useIntroSkip'
export * from './aniskip'
export * from './resolve'
export * from './plan'
export { useIntroSkipStore } from '../stores/intro-skip'
export type { IntroSkipItem, EpisodeSkipData, SkipInterval } from '../stores/intro-skip'
```

- [ ] **Step 4: 跑全量测试（shared 此时应全绿）**

```bash
pnpm --filter @zplayer/shared test
```

预期：PASS（527+ 既有 + 本计划新增 ~22 用例）。

- [ ] **Step 5: 类型检查（此 Task 后旧薄壳已删，编译应恢复）**

```bash
pnpm build:shared
```

预期：成功（Player.vue 用的 `getCached` 薄壳已被 Task 8 替换——**若 vue-tsc 报 Player.vue 的 `getCached` 不存在属预期**，desktop 类型检查在 Task 8 后跑 `pnpm type-check` 收口）。

- [ ] **Step 6: Commit**

```bash
git add packages/shared/src/video/stores/setting.ts packages/shared/src/video/intro-skip/useIntroSkip.ts packages/shared/src/video/intro-skip/index.ts
git commit -m "feat(intro-skip): useIntroSkip 完整版（fetchIntervals 解析链 + getPlan 三级降级）"
```

---

### Task 8: `Player.vue` 集成（删 bug 代码 + 消费统一区间模型）

**Files:**
- Modify: `apps/desktop/src/views/Player.vue`
- Modify: `apps/desktop/src/api/http.ts`（IPC 域名清单 +2）

无组件单测（desktop 无组件测试基建），验证靠 Task 10 的 `pnpm type-check` + 真机验收。

- [ ] **Step 0: IPC 代理清单加 AniSkip / AniList 域名（关键）**

`apps/desktop/src/api/http.ts` 的 `IPC_HOST_PATTERNS` 数组（`themoviedb.org` 那条附近）追加：

```ts
  // AniSkip / AniList：国内直连不稳（策略：开代理时查询、一次成功永久缓存），
  // 走主进程 zplayer:fetch 跟随本地代理（与 themoviedb.org 同理由）。
  /(^|\.)aniskip\.com$/,
  /(^|\.)anilist\.co$/,
```

不加这两条，用户开 Clash 时渲染层 web fetch 仍可能直连失败，"尽力而为"策略落空。

- [ ] **Step 1: import 调整**

文件头部把：

```ts
import { useIntroSkip } from '@zplayer/shared/video'
```

所在 import 块补充类型导入（与现有 import 合并即可）：

```ts
import { useIntroSkip, type IntroSkipPlan } from '@zplayer/shared/video'
```

同时**删除** `getPlaybackSkipPlan` 的 import 与调用（Player.vue 是它唯一调用方；`playback-skip.ts` 及其测试保留不动，mobile 将来可用）。

- [ ] **Step 2: 删除隐式学习 bug 代码（3 处）**

1. 删 `let behaviorState: { seekTo: number; since: number } | null = null`（约 :78）
2. 删 `onloadedmetadata` 内整个 `video.addEventListener('seeked', ...)` 块（`// 行为学习：区分…` 到对应闭括号，约 :417-425）
3. 删 `ontimeupdate` 内 drift 判定块（`// 行为学习：用户手动拖到 OP 区域后持续观看 30s…` 到 `behaviorState = null }` 的整段，约 :445-454）

- [ ] **Step 3: 加 livePlan ref（`const cacheBusy = ref(false)` 附近）**

```ts
/** 当前集的跳过区间（aniskip 数据迟到时更新，timeupdate 消费）。 */
const livePlan = ref<IntroSkipPlan | null>(null)
```

- [ ] **Step 4: 替换 `onloadedmetadata` 的 plan 计算段**

将现有「跳过片头片尾：逐片缓存（行为学习）优先…」到 `showOutroSkip.value = false` 整段替换为：

```ts
    const duration = video.duration
    const episode = currentIndex.value + 1
    // 三级降级：aniskip 集级 > behavior 番级 > 全局默认值（spec §4.4）
    const plan = introSkip.getPlan(filmName.value, episode, duration)
    livePlan.value = plan
    const canAutoSkip = playerStore.autoSkipIntroOutro && (!isInRoom.value || isOwner.value)

    let startAt = seek
    outroStartTime = canAutoSkip && plan.ed ? plan.ed.start : null
    // 起播跳过 + 续播不闪跳：续播点在 OP 区间内 → 直接起播于 op.end
    if (canAutoSkip && plan.op && Number.isFinite(duration)) {
      const opEnd = Math.min(plan.op.end, duration - 1)
      if (opEnd > 0) startAt = Math.max(startAt, opEnd)
    }
    seekTime.value = startAt
    // 已续播到片尾时不再立刻切集，让用户把这一段看完。
    hasSkippedOutro.value = outroStartTime != null && startAt >= outroStartTime
    if (startAt > 0 && Number.isFinite(duration)) player.seek(startAt)
    // 播放速率
    video.playbackRate = playerStore.defaultPlaybackRate

    // 兜底教学按钮：无任何逐片数据时显示（spec §4.4）
    showQuickSkip.value = !introSkip.hasPerFilmData(filmName.value, episode) && playerStore.autoSkipIntroOutro
    showOutroSkip.value = false

    // fire-and-forget 解析（切集作废，spec §4.4 数据迟到生效）。
    // 注意直接用 initPlayer 顶部的 const session = ++skipSession（:331），不要重新声明。
    introSkip.fetchIntervals(filmName.value, episode).then((late) => {
      if (session !== skipSession || !late) return
      livePlan.value = late
      showQuickSkip.value = false // 有数据了，收起教学按钮
      // 补跳必须过房间守卫（决策 #10：follower 只跟随 owner，不自主 seek）
      if (!canAutoSkip) return
      if (late.ed) outroStartTime = late.ed.start
      const v = videoEl.value
      if (v && !v.paused && late.op && v.currentTime >= late.op.start && v.currentTime < late.op.end - 5) {
        dp?.seek(late.op.end)
      }
    })
```

- [ ] **Step 5: 替换 `ontimeupdate` 内 drift 段位置为 op 区间自动跳**

在 `if (autoSkipOutro(video, outroStartTime, session)) return` 之后（原 drift 段的位置）插入：

```ts
    // op 区间自动跳（livePlan 支持数据迟到生效）
    const live = livePlan.value
    if (
      live?.op
      && playerStore.autoSkipIntroOutro
      && (!isInRoom.value || isOwner.value)
      && time >= live.op.start
      && time < live.op.end - 5
    ) {
      dp?.seek(live.op.end)
      showQuickSkip.value = false
      return
    }
```

（`showOutroSkip` 的显示判定段——「片尾跳过提示：进入片尾区…」——保持现状不动，`outroStartTime` 语义未变。）

- [ ] **Step 6: `quickSkip()` 加显式记录**

```ts
/** 快速跳过：跳到 OP 结束区域（+quickSkipSeconds），落点即该片 head（显式记录）。 */
function quickSkip() {
  const video = videoEl.value
  if (!video || !Number.isFinite(video.duration)) return
  const target = Math.min(video.currentTime + playerStore.quickSkipSeconds, video.duration - 1)
  dp?.seek(target)
  introSkip.recordBehavior(filmName.value, Math.round(target))
  showQuickSkip.value = false
}
```

- [ ] **Step 7: `skipOutro()` 加显式记录**

```ts
/** 片尾跳过：tail = duration - currentTime；最后一集或关闭自动下一集时暂停。 */
function skipOutro() {
  showOutroSkip.value = false
  const video = videoEl.value
  if (video && Number.isFinite(video.duration)) {
    introSkip.recordBehavior(filmName.value, undefined, Math.round(video.duration - video.currentTime))
  }
  if (playerStore.autoPlayNext && currentIndex.value < playUrls.value.length - 1) {
    switchEpisode(currentIndex.value + 1)
  } else {
    if (video) video.pause()
  }
}
```

- [ ] **Step 8: 类型检查**

```bash
pnpm type-check
```

预期：desktop 无新增错误（mobile 的 type-check 与本次无关，若有预先存在的报错对照 `git stash` 前后一致即可——记忆 `project-cover-test-preexisting-fail` / `interruptReason type 不一致` 是已知预先存在项）。

- [ ] **Step 9: Commit**

```bash
git add apps/desktop/src/views/Player.vue apps/desktop/src/api/http.ts
git commit -m "feat(player): 接入 AniSkip 自动跳过 + 删隐式学习 bug 代码 + 房间守卫统一"
```

---

### Task 9: `Settings.vue`（文案 + AniSkip 地址 + 数据管理）

**Files:**
- Modify: `apps/desktop/src/views/Settings.vue`

- [ ] **Step 1: script 部分加 store 引用**

在现有 store 引用处（`usePlayerStore` 等）追加：

```ts
import { useIntroSkipStore } from '@zplayer/shared/video'
const introSkipStore = useIntroSkipStore()

function formatSkipMeta(item: { malId?: number; episodes?: Record<string, unknown>; head?: number; tail?: number }): string {
  if (item.malId != null) {
    const n = Object.keys(item.episodes || {}).length
    return `MAL ${item.malId}${n ? ` · ${n} 集` : ''}`
  }
  const parts: string[] = []
  if (item.head != null && item.head > 0) parts.push(`头 ${item.head}s`)
  if (item.tail != null && item.tail > 0) parts.push(`尾 ${item.tail}s`)
  return parts.length ? `行为记录（${parts.join(' / ')}）` : '空记录'
}
```

- [ ] **Step 2: 「自动跳过片头片尾」section 的文案与新增 UI**

把 set-hint 替换为：

```html
          <div class="set-hint">开启后优先使用 AniSkip 数据库每集精确跳过片头片尾；无数据的番显示跳过按钮，点击即记忆该片跳过点。下方默认值只在没有任何数据时生效。</div>
```

在 `<details class="set-advanced">` 之前插入 AniSkip 地址输入行：

```html
          <div class="set-row">
            <span class="set-text">AniSkip 服务地址</span>
            <div class="slider-wrap">
              <!-- 绑定方式照抄本文件 tmdbApiKey 输入框的现有写法，绑定到 settingStore.aniskipBaseUrl -->
              <n-input
                :placeholder="'留空禁用在线查询；可填自建反代'"
                size="small"
                style="width: 220px;"
              />
            </div>
          </div>
```

**注意**：绑定不要照抄上面这个占位——先看 Settings.vue 里 `tmdbApiKey` 输入框的现有绑定写法（它一定有），完全照那个模式绑 `settingStore.aniskipBaseUrl`。如果 Settings.vue 里 setting store 变量名不同（比如 `settingsStore`），对齐现有命名。

在 section 末尾（set-hint 之后）追加数据管理折叠区：

```html
          <details class="set-advanced">
            <summary>跳过数据管理（{{ introSkipStore.items.length }} 部）</summary>
            <div v-if="introSkipStore.items.length">
              <div v-for="item in introSkipStore.items" :key="item.id" class="set-row">
                <span class="set-text">{{ item.id }}</span>
                <div class="row-right">
                  <span class="set-val">{{ formatSkipMeta(item) }}</span>
                  <n-button size="tiny" quaternary type="error" @click="introSkipStore.removeSkip(item.id)">删除</n-button>
                </div>
              </div>
              <div class="set-row">
                <span class="set-text"></span>
                <n-button size="small" quaternary type="error" @click="introSkipStore.clearSkips()">清空全部</n-button>
              </div>
            </div>
            <div v-else class="set-hint" style="padding: 8px 0;">暂无数据（播放番剧或点击跳过按钮后生成）</div>
          </details>
```

（`n-button` 若未在 template 中用过，补进 naive-ui 组件 import；样式类 `set-row` / `set-advanced` / `row-right` / `set-val` 均为该文件已有。）

- [ ] **Step 3: 验证**

```bash
pnpm type-check
```

预期：无新增错误。

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src/views/Settings.vue
git commit -m "feat(settings): AniSkip 地址配置 + 跳过数据管理 + 文案修正"
```

---

### Task 10: 收尾验证

- [ ] **Step 1: 全量测试**

```bash
pnpm --filter @zplayer/shared test
```

预期：全绿。

- [ ] **Step 2: 构建校验**

```bash
pnpm build:shared
pnpm type-check
```

预期：通过（预先存在的 mobile 报错除外，对照 `git stash` 前后差异判断）。

- [ ] **Step 3: 真机验收（按 spec §6 九条执行）**

启动 desktop：

```bash
pnpm dev:desktop
```

逐条核对 spec 验收清单（热门番第 1 集自动跳 / 第 2 集秒级 / 续作走链 / 留空禁用 / 房间 follower / 数据管理 / WebDAV 同步）。**重点看 console 的 `[intro-skip]` 日志**：解析链三跳每步成功与否在这里留档（spec §4.6 错配收集）。

- [ ] **Step 4: 验收通过后最终提交（如有收尾修正）**

```bash
git add -A
git commit -m "feat(intro-skip): AniSkip 自动跳过片头片尾（desktop）"
```

---

## 自查记录（Self-Review）

- **Spec 覆盖**：§4.1 三跳 API → Task 4/5/6；§4.2 数据模型/季提取/保险丝 → Task 1/2；§4.3 统一区间模型/文件清单 → Task 3/7；§4.4 播放器集成（删 bug 代码/守卫统一/迟到生效/续播不闪跳/显式记录）→ Task 8；§4.5 设置页 → Task 9；§4.6 错误处理与留档 → Task 5/7/8；§5 测试 → Task 1-5；§6 验收 → Task 10。无缺口。
- **类型一致**：`IntroSkipPlan`（Task 3 定义、Task 7/8 消费）、`EpisodeSkipData`/`SkipInterval`（Task 2 定义、Task 3/4 消费）、`normalizeTitle()` 返回 `{title, season, id}`（Task 1 定义、Task 2/7 消费）已逐一核对。
- **对 spec 的两处细化修正**（已在前置说明声明）：`recordBehavior` 部分更新语义；v1 resolve 不传 year/type/originName（路由无此数据）。
- **执行前二次审核修正（3 处，源自现有代码核对）**：
  1. **Task 8 Step 0 新增**：`IPC_HOST_PATTERNS` 加 `aniskip.com` / `anilist.co`——desktop 域名分流机制里受限域名走主进程 Node fetch（跟随本地代理，TMDB 即此先例），不进清单则开代理也可能查不通。
  2. **Task 8 Step 4**：`session` 直接用 `initPlayer` 顶部的 `const session = ++skipSession`（Player.vue:331），不重新声明（避免遮蔽）；数据迟到补跳加 `canAutoSkip` 守卫（决策 #10：follower 不自主 seek）。
  3. **Task 7**：`http<AniskipResponse>` 显式类型替代 `as never`。
  - 另核对确认：`fetchRequest` 对 string 型 `data` 直接做 body（`JSON.stringify` + 显式 `Content-Type` 的写法无双重序列化）；4xx/429 在 IPC 与渲染层两条路径都安全降级到 null。
