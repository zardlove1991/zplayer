# 设置页整合（26→13）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把桌面设置 rail 从 26 项 7 组整合为 13 项（7 个 tab hub + 6 独立项），相关配置同页管理，旧深链永久兼容。

**Architecture:** 数据驱动的通用 `SettingsHub.vue` 容器（顶部 pill tab + KeepAlive 惰性保活）+ `settings-sections.ts` 单一事实源延伸（hub 注册表 + 别名映射 + tab 级 capability）。section 组件原样搬入 tab，唯一真重构是聚合插件块从 SyncSettings 抽出为模块单例 composable + 独立组件。四阶段迁移，每阶段独立可发布。

**Tech Stack:** Vue 3 `<script setup lang="ts">` / Naive UI / @vicons/ionicons5 / Pinia / Vitest + happy-dom / vue-tsc

**设计稿:** `docs/superpowers/specs/2026-11-20-settings-consolidation-design.md`（已定稿：方案 A + 聚合插件归内容源 + 顶部 pill）

**门禁命令（每阶段收尾跑）:**
```bash
cd packages/desktop-ui && npx vitest run          # 全量（当前基线 331）
cd packages/app-core && npx vitest run            # 14
cd packages/desktop-ui && npx vue-tsc --noEmit    # 干净
cd apps/tv && npx vue-tsc --noEmit                # 干净
```
注意：desktop-ui/shared/app-core 无 eslint 配置，不跑 lint。app-core 单独 vue-tsc 有 16 个预存噪音（persist/svg?raw），门禁走消费壳。

---

## 文件结构

| 文件 | 责任 | 动作 |
|---|---|---|
| `packages/desktop-ui/src/views/settings-sections.ts` | 白名单 + hub 注册表 + 别名 + capability 单一事实源 | 重写（演进） |
| `packages/desktop-ui/src/views/settings-sections.test.ts` | 上述事实源测试 | 重写（演进） |
| `packages/desktop-ui/src/components/settings/SettingsHub.vue` | 通用 hub 容器（pill tab + KeepAlive + 事件转发 + tabProps） | 新建 |
| `packages/desktop-ui/src/components/settings/SettingsHub.test.ts` | 容器测试 | 新建 |
| `packages/desktop-ui/src/composables/useAggregatePlugin.ts` | 聚合插件模块单例状态 + 逻辑（跨 hub 共享） | 新建 |
| `packages/desktop-ui/src/components/settings/AggregatePluginSettings.vue` | 聚合插件 tab UI + 快照上报 | 新建 |
| `packages/desktop-ui/src/components/settings/SyncSettings.vue` | 移除聚合块，改用 composable | 修改 |
| `packages/desktop-ui/src/components/settings/config-transfer.ts` | 加 `SyncCoreSnapshot` 类型 | 修改 |
| `packages/desktop-ui/src/views/Settings.vue` | 分发 hub/独立项 + 快照合并 + tab 导航 | 重写（演进） |
| `packages/desktop-ui/src/components/SettingsNav.vue` | 13 项导航 | 修改（演进） |
| `packages/desktop-ui/src/components/SettingsNav.test.ts` | 导航测试 | 修改 |
| `packages/desktop-ui/src/components/settings/DiscoverSettings.vue` | 死组件 | 删除（P4） |

**canonical id（13）:** `content-sources` `appearance-home` `sync-share` `integrations` `shortcuts` `network` `playback-meta` `magnet` `video-data` `music` `novel-reader` `cache` `about`

**tab id 沿用旧 section id**（sources/tvbox/rule-debug/aggregate-plugin/sync/config-qr/share/ai/pan/emby/extension-bridge/news/appearance/wallpaper/home/playback/tmdb/torrent/magnet-search/novel/novel-data）。

**hub 注册表用懒加载组件**（`() => import(...)`）：settings-sections.ts 被 node 环境测试导入，不能静态 import .vue（naive-ui 模块顶层引用 window）。hub 内 `defineAsyncComponent` + Map 缓存保证 KeepAlive 按稳定类型保活。

---

## Phase 1：基础设施 + 内容源 hub

### Task 1: settings-sections.ts 注册表 + 别名 + tab 级 capability

**Files:**
- Modify: `packages/desktop-ui/src/views/settings-sections.ts`（全文重写）
- Test: `packages/desktop-ui/src/views/settings-sections.test.ts`（全文重写）

- [ ] **Step 1: 写失败测试**

`settings-sections.test.ts` 全文替换为：

```ts
import { describe, expect, it } from 'vitest'
import {
  isSectionAvailable, isTabAvailable, resolveSettingsSection, resolveSettingsTab,
  SECTION_REQUIRES, SETTINGS_HUBS, SETTINGS_SECTIONS,
} from './settings-sections'

const fullCaps = { legacyServices: true, globalShortcuts: true, videoCache: true }
const tauriCaps = { legacyServices: false, globalShortcuts: true, videoCache: true }

describe('hub 注册表一致性', () => {
  it('每个 hub 的 tab requires 合法，hub id 在白名单', () => {
    for (const [hubId, tabs] of Object.entries(SETTINGS_HUBS)) {
      expect(SETTINGS_SECTIONS).toContain(hubId)
      for (const tab of tabs!) {
        if (tab.requires) expect(['legacyServices', 'globalShortcuts', 'videoCache']).toContain(tab.requires)
      }
    }
  })
  it('SECTION_REQUIRES 只引用独立项（hub 的依赖在 tab 上）', () => {
    for (const section of Object.keys(SECTION_REQUIRES)) {
      expect(SETTINGS_SECTIONS).toContain(section)
      expect(SETTINGS_HUBS[section as keyof typeof SETTINGS_HUBS]).toBeUndefined()
    }
  })
})

describe('内容源 hub capability（tab 级）', () => {
  it('tvbox tab 依赖 legacyServices，其余恒可用', () => {
    const tabs = SETTINGS_HUBS['content-sources']!
    const tvbox = tabs.find(t => t.id === 'tvbox')!
    expect(isTabAvailable(tvbox, tauriCaps)).toBe(false)
    expect(isTabAvailable(tvbox, fullCaps)).toBe(true)
    for (const id of ['sources', 'aggregate-plugin', 'rule-debug']) {
      expect(isTabAvailable(tabs.find(t => t.id === id)!, tauriCaps)).toBe(true)
    }
  })
  it('hub 任一 tab 可用则显示', () => {
    expect(isSectionAvailable('content-sources', tauriCaps)).toBe(true)
    expect(isSectionAvailable('content-sources', fullCaps)).toBe(true)
  })
})

describe('独立项 capability（沿用旧语义）', () => {
  it('shortcuts 依赖 globalShortcuts，cache 依赖 videoCache', () => {
    expect(isSectionAvailable('shortcuts', { ...tauriCaps, globalShortcuts: false })).toBe(false)
    expect(isSectionAvailable('cache', { ...fullCaps, videoCache: false })).toBe(false)
    expect(isSectionAvailable('shortcuts', tauriCaps)).toBe(true)
    expect(isSectionAvailable('cache', fullCaps)).toBe(true)
  })
})

describe('深链解析（别名永久兼容）', () => {
  it('内容源旧 id 解析到 hub + tab', () => {
    for (const id of ['sources', 'tvbox', 'rule-debug']) {
      expect(resolveSettingsSection(id)).toBe('content-sources')
      expect(resolveSettingsTab(id)).toBe(id)
    }
  })
  it('aggregate-plugin 旧别名改指内容源 hub', () => {
    expect(resolveSettingsSection('aggregate-plugin')).toBe('content-sources')
    expect(resolveSettingsTab('aggregate-plugin')).toBe('aggregate-plugin')
  })
  it('未迁移 id 仍解析为自身，tab 为 null', () => {
    expect(resolveSettingsSection('appearance')).toBe('appearance')
    expect(resolveSettingsTab('appearance')).toBeNull()
  })
  it('canonical id 直接解析', () => {
    expect(resolveSettingsSection('content-sources')).toBe('content-sources')
  })
  it('未知值回退 null', () => {
    expect(resolveSettingsSection(undefined)).toBeNull()
    expect(resolveSettingsSection('discover')).toBeNull()
    expect(resolveSettingsSection('__unknown__')).toBeNull()
    expect(resolveSettingsTab('__unknown__')).toBeNull()
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/desktop-ui && npx vitest run src/views/settings-sections.test.ts`
Expected: FAIL（`SETTINGS_HUBS`/`isTabAvailable`/`resolveSettingsTab` 未导出）

- [ ] **Step 3: 重写 settings-sections.ts**

```ts
// 桌面设置页 section 白名单 + hub 注册表 + 深链别名 + capability 过滤的单一事实源。
// 整合（2026-11-20 spec）：26 项 → 13 项（7 hub + 6 独立）。旧 id 经 SECTION_ALIASES
// 永久解析到 hub + tab；未迁移的旧 id 仍是 canonical（随阶段推进移入别名表）。
// hub 注册表用懒加载组件：本文件被 node 环境测试导入，静态 import .vue 会拖入
// naive-ui 模块顶层 window 引用。
import type { Component } from 'vue'
import {
  BugOutline, ExtensionPuzzleOutline, ServerOutline, TvOutline,
} from '@vicons/ionicons5'
import type { DesktopCapabilities } from '../platform/types'

export const SETTINGS_SECTIONS = [
  'content-sources',
  'home', 'appearance', 'shortcuts', 'wallpaper', 'sync', 'config-qr', 'tmdb', 'playback', 'video-data',
  'music', 'novel', 'novel-data', 'cache', 'ai', 'pan', 'torrent', 'magnet-search', 'news', 'emby', 'share', 'extension-bridge', 'network', 'about',
] as const

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export type SettingsSectionRequires = 'legacyServices' | 'globalShortcuts' | 'videoCache'
export type SettingsCapabilitySet = Pick<DesktopCapabilities, SettingsSectionRequires>

export interface SettingsTab {
  id: string
  label: string
  icon: Component
  component: () => Promise<{ default: Component }>
  requires?: SettingsSectionRequires
}

/** hub → tabs。随迁移阶段增长；tab id 沿用旧 section id（深链别名直达）。 */
export const SETTINGS_HUBS: Partial<Record<SettingsSection, SettingsTab[]>> = {
  'content-sources': [
    { id: 'sources', label: '源管理', icon: ServerOutline, component: () => import('../components/sources/SourceManager.vue') },
    { id: 'tvbox', label: 'TVBox 导入', icon: TvOutline, component: () => import('../components/settings/TvboxSettings.vue'), requires: 'legacyServices' },
    { id: 'aggregate-plugin', label: '聚合插件', icon: ExtensionPuzzleOutline, component: () => import('../components/settings/AggregatePluginSettings.vue') },
    { id: 'rule-debug', label: '源诊断', icon: BugOutline, component: () => import('../components/settings/RuleDebugSettings.vue') },
  ],
}

/** 旧 id → hub + tab（永久保留，书签/历史 URL 兜底）。只收录已迁移的 id。 */
export const SECTION_ALIASES: Record<string, { section: SettingsSection, tab: string }> = {
  'sources': { section: 'content-sources', tab: 'sources' },
  'tvbox': { section: 'content-sources', tab: 'tvbox' },
  'rule-debug': { section: 'content-sources', tab: 'rule-debug' },
  'aggregate-plugin': { section: 'content-sources', tab: 'aggregate-plugin' },
}

export function resolveSettingsSection(value: unknown): SettingsSection | null {
  if (typeof value !== 'string') return null
  if ((SETTINGS_SECTIONS as readonly string[]).includes(value)) return value as SettingsSection
  return SECTION_ALIASES[value]?.section ?? null
}

/** 旧 id → hub 内 tab id；非别名返回 null（hub 用首个可用 tab 兜底）。 */
export function resolveSettingsTab(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return SECTION_ALIASES[value]?.tab ?? null
}

/** 独立项依赖表（hub 的依赖在 tab.requires，不在此表）。 */
export const SECTION_REQUIRES: Partial<Record<SettingsSection, SettingsSectionRequires>> = {
  shortcuts: 'globalShortcuts',
  wallpaper: 'legacyServices',
  pan: 'legacyServices',
  torrent: 'legacyServices',
  share: 'legacyServices',
  'extension-bridge': 'legacyServices',
  cache: 'videoCache',
}

export function isTabAvailable(tab: SettingsTab, caps: SettingsCapabilitySet): boolean {
  return !tab.requires || caps[tab.requires] === true
}

/** hub：任一 tab 可用则显示；独立项：查 SECTION_REQUIRES。 */
export function isSectionAvailable(section: SettingsSection, caps: SettingsCapabilitySet): boolean {
  const tabs = SETTINGS_HUBS[section]
  if (tabs) return tabs.some(t => isTabAvailable(t, caps))
  const req = SECTION_REQUIRES[section]
  return !req || caps[req] === true
}
```

注意：`wallpaper`/`pan`/`torrent`/`share`/`extension-bridge` 此时仍是独立项（未迁移），保留在 SECTION_REQUIRES；迁移后移除（Task 5-9）。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/desktop-ui && npx vitest run src/views/settings-sections.test.ts`
Expected: PASS（9 例）。此时 AggregatePluginSettings.vue 尚未创建——懒加载不执行，测试不触碰组件文件，绿。

- [ ] **Step 5: Commit**

```bash
git add packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts
git commit -m "feat(settings): hub 注册表+深链别名+tab 级 capability 基础设施——content-sources hub 先行（源管理/TVBox/聚合插件/源诊断），旧 id 永久别名解析，懒加载组件防 node 测试拖入 naive-ui；门禁 settings-sections 9 例" -- packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts
```

---

### Task 2: SettingsHub 通用容器

**Files:**
- Create: `packages/desktop-ui/src/components/settings/SettingsHub.vue`
- Test: `packages/desktop-ui/src/components/settings/SettingsHub.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { setDesktopPlatform, resetDesktopPlatformForTest } from '@/platform/current'
import { createFakePlatform } from '../../../test/fake-platform'
import SettingsHub from './SettingsHub.vue'
import { SETTINGS_HUBS } from '@/views/settings-sections'

// 测试 hub：两个假 tab（惰性组件 + 事件上报），不依赖真实 section。
// 挂载计数用非响应式模块变量（setup 每次挂载跑一次；KeepAlive 复用时不重跑）——
// 响应式计数在 render 里自增会触发无限重渲染。
let tabAMounts = 0
const TabA = defineComponent({
  name: 'TabA',
  emits: ['navigate'],
  setup(_, { emit }) {
    tabAMounts++
    const count = tabAMounts
    return () => h('div', { class: 'tab-a' }, [
      h('span', `A 挂载 ${count}`),
      h('button', { class: 'a-nav', onClick: () => emit('navigate', 'sources') }, 'nav'),
    ])
  },
})
const TabB = defineComponent({ name: 'TabB', setup: () => () => h('div', { class: 'tab-b' }, 'B') })
const LazyA = () => Promise.resolve({ default: TabA })
const LazyB = () => Promise.resolve({ default: TabB })

beforeEach(() => {
  setActivePinia(createPinia())
  setDesktopPlatform(createFakePlatform().platform)
  tabAMounts = 0
  SETTINGS_HUBS['content-sources'] = [
    { id: 'tab-a', label: '甲', icon: { template: '<i/>' } as any, component: LazyA },
    { id: 'tab-b', label: '乙', icon: { template: '<i/>' } as any, component: LazyB },
  ]
})
afterEach(() => { resetDesktopPlatformForTest(); vi.restoreAllMocks() })

it('渲染可见 tab，默认首个，点击切换且 KeepAlive 保活', async () => {
  const w = mount(SettingsHub, { props: { hubId: 'content-sources' } })
  await flushPromises()
  expect(w.findAll('.hub-tab')).toHaveLength(2)
  expect(w.find('.tab-a').exists()).toBe(true)
  await w.findAll('.hub-tab')[1].trigger('click')
  await flushPromises()
  expect(w.find('.tab-b').exists()).toBe(true)
  await w.findAll('.hub-tab')[0].trigger('click')
  await flushPromises()
  // 保活：TabA 重新显示时 setup 不重跑（挂载计数仍为 1）
  expect(w.find('.tab-a').text()).toContain('A 挂载 1')
  expect(tabAMounts).toBe(1)
  w.unmount()
})

it('initialTab 深链直达 + 后续变更切 tab', async () => {
  const w = mount(SettingsHub, { props: { hubId: 'content-sources', initialTab: 'tab-b' } })
  await flushPromises()
  expect(w.find('.tab-b').exists()).toBe(true)
  await w.setProps({ initialTab: 'tab-a' })
  await flushPromises()
  expect(w.find('.tab-a').exists()).toBe(true)
  w.unmount()
})

it('tab 事件向上转发（navigate）', async () => {
  const w = mount(SettingsHub, { props: { hubId: 'content-sources' } })
  await flushPromises()
  await w.get('.a-nav').trigger('click')
  expect(w.emitted('navigate')).toEqual([['sources']])
  w.unmount()
})

it('tabProps 按 tab 注入 props', async () => {
  const TabC = defineComponent({ name: 'TabC', props: ['msg'], setup: p => () => h('div', { class: 'tab-c' }, p.msg) })
  SETTINGS_HUBS['content-sources'] = [
    { id: 'tab-c', label: '丙', icon: { template: '<i/>' } as any, component: () => Promise.resolve({ default: TabC }) },
  ]
  const w = mount(SettingsHub, { props: { hubId: 'content-sources', tabProps: { 'tab-c': { msg: '注入成功' } } } })
  await flushPromises()
  expect(w.find('.tab-c').text()).toBe('注入成功')
  w.unmount()
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/desktop-ui && npx vitest run src/components/settings/SettingsHub.test.ts`
Expected: FAIL（SettingsHub.vue 不存在）

- [ ] **Step 3: 实现 SettingsHub.vue**

```vue
<script setup lang="ts">
// 通用设置 hub 容器（2026-11-20 整合 spec §4.1）：顶部 pill tab + KeepAlive
// 惰性保活 + tabProps 注入 + 子件事件转发。数据驱动：tab 注册表在
// views/settings-sections.ts（单一事实源），本组件不含任何具体 section 知识。
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import type { Component } from 'vue'
import { NIcon } from 'naive-ui'
import { SETTINGS_HUBS, isTabAvailable } from '@/views/settings-sections'
import type { SettingsTab } from '@/views/settings-sections'
import { getDesktopPlatform } from '@/platform/current'
import type { AggregateTransferInput, AiTransferInput, SyncCoreSnapshot } from './config-transfer'

defineOptions({ name: 'SettingsHub' })

const props = defineProps<{
  hubId: string
  initialTab?: string | null
  tabProps?: Record<string, Record<string, unknown>>
}>()

const emit = defineEmits<{
  navigate: [target: string]
  'transfer-change': [snapshot: SyncCoreSnapshot]
  'aggregate-change': [snapshot: AggregateTransferInput]
  'ai-change': [snapshot: AiTransferInput]
  'tmdb-change': [value: string]
}>()

const capabilities = getDesktopPlatform().capabilities

const visibleTabs = computed<SettingsTab[]>(() =>
  (SETTINGS_HUBS[props.hubId as keyof typeof SETTINGS_HUBS] ?? []).filter(t => isTabAvailable(t, capabilities)),
)

function firstAvailable(): string {
  return visibleTabs.value[0]?.id ?? ''
}

const active = ref(
  props.initialTab && visibleTabs.value.some(t => t.id === props.initialTab)
    ? props.initialTab
    : firstAvailable(),
)

// 深链/导航变更：非空且可见才切；null 保持当前（hub 内导航不重置）
watch(() => props.initialTab, (t) => {
  if (t && visibleTabs.value.some(x => x.id === t)) active.value = t
})
// capability 变化或注册表演进后当前 tab 被隐藏：回退首个可用
watch(visibleTabs, (tabs) => {
  if (!tabs.some(t => t.id === active.value)) active.value = firstAvailable()
})

// 懒加载组件包装缓存：KeepAlive 按组件类型保活，包装器必须稳定
const asyncCache = new Map<string, Component>()
const activeComponent = computed<Component | null>(() => {
  const tab = visibleTabs.value.find(t => t.id === active.value)
  if (!tab) return null
  let comp = asyncCache.get(tab.id)
  if (!comp) {
    comp = defineAsyncComponent(tab.component)
    asyncCache.set(tab.id, comp)
  }
  return comp
})
</script>

<template>
  <div class="settings-hub">
    <div class="hub-tabs" role="tablist">
      <button
        v-for="t in visibleTabs"
        :key="t.id"
        class="hub-tab"
        :class="{ active: t.id === active }"
        role="tab"
        :aria-selected="t.id === active"
        :data-tv-focus="true"
        @click="active = t.id"
      >
        <n-icon :size="14"><component :is="t.icon" /></n-icon>
        <span>{{ t.label }}</span>
      </button>
    </div>
    <div class="hub-body">
      <KeepAlive>
        <component
          :is="activeComponent"
          v-if="activeComponent"
          v-bind="tabProps?.[active] ?? {}"
          @navigate="emit('navigate', $event)"
          @transfer-change="emit('transfer-change', $event)"
          @aggregate-change="emit('aggregate-change', $event)"
          @ai-change="emit('ai-change', $event)"
          @tmdb-change="emit('tmdb-change', $event)"
        />
      </KeepAlive>
    </div>
  </div>
</template>

<style scoped>
.settings-hub { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.hub-tabs {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
  padding: 2px 0 12px;
  overflow-x: auto;
  scrollbar-width: none;
}
.hub-tabs::-webkit-scrollbar { display: none; }
.hub-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  flex: none;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out);
}
.hub-tab:hover { border-color: var(--border-hover); color: var(--text-primary); }
.hub-tab.active {
  background: var(--accent-gradient);
  border-color: transparent;
  color: var(--on-primary, #fff);
  font-weight: 600;
}
.hub-body { flex: 1; min-height: 0; overflow-y: auto; }
</style>
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/desktop-ui && npx vitest run src/components/settings/SettingsHub.test.ts`
Expected: PASS（4 例）

- [ ] **Step 5: Commit**

```bash
git add packages/desktop-ui/src/components/settings/SettingsHub.vue packages/desktop-ui/src/components/settings/SettingsHub.test.ts
git commit -m "feat(settings): SettingsHub 通用容器——pill tab + KeepAlive 惰性保活（defineAsyncComponent Map 缓存稳定类型）+ tabProps 注入 + 五事件转发 + capability 隐藏回退；4 例容器测试" -- packages/desktop-ui/src/components/settings/SettingsHub.vue packages/desktop-ui/src/components/settings/SettingsHub.test.ts
```

---

### Task 3: 聚合插件抽出（composable 单例 + 独立组件 + SyncSettings 瘦身）

**Files:**
- Create: `packages/desktop-ui/src/composables/useAggregatePlugin.ts`
- Create: `packages/desktop-ui/src/components/settings/AggregatePluginSettings.vue`
- Modify: `packages/desktop-ui/src/components/settings/config-transfer.ts`（加类型）
- Modify: `packages/desktop-ui/src/components/settings/SyncSettings.vue`（删聚合块）
- Test: `packages/desktop-ui/src/components/settings/AggregatePluginSettings.test.ts`

**背景耦合（必须保持的行为）:**
1. `saveWebDAVConfig` 成功后若 `aggregatePlugin.enabled` → 自动 `loadAggregate()`（SyncSettings.vue:250）。抽出后跨 hub 仍要触发 → composable 单例 + `loadIfEnabled()`。
2. TV 配对载荷读 `aggregateFilename`（SyncSettings.vue:343）→ 改读 composable。
3. config-qr 快照含 `aggregatePlugin: {enabled, filename}`，实时表单语义 → 组件 watch immediate 上报 `aggregate-change`；Settings.vue 合并（Task 4）。

- [ ] **Step 1: 写失败测试**

```ts
// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { NMessageProvider } from 'naive-ui'
import { defineComponent, h } from 'vue'
import { useSettingStore } from '@zplayer/shared/video'
import AggregatePluginSettings from './AggregatePluginSettings.vue'
import { resetAggregatePluginForTest, useAggregatePlugin } from '@/composables/useAggregatePlugin'

vi.mock('@/utils/aggregate-plugin', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/utils/aggregate-plugin')>()
  return { ...mod, loadAggregatePlugin: vi.fn() }
})
import { loadAggregatePlugin } from '@/utils/aggregate-plugin'
const mockLoad = vi.mocked(loadAggregatePlugin)

const Harness = defineComponent({
  setup: () => () => h(NMessageProvider, null, { default: () => h(AggregatePluginSettings) }),
})

beforeEach(() => {
  setActivePinia(createPinia())
  resetAggregatePluginForTest()
  mockLoad.mockReset()
})

it('挂载即上报聚合快照（immediate），表单编辑实时跟进', async () => {
  const w = mount(Harness)
  await flushPromises()
  const first = w.findComponent(AggregatePluginSettings).emitted('aggregateChange')
  expect(first?.[0]).toEqual([{ enabled: false, filename: 'zplayer-aggregate.js' }])
  w.unmount()
})

it('表单编辑实时跟进快照（经输入框，不直接在测试体调 composable）', async () => {
  const w = mount(Harness)
  await flushPromises()
  const comp = w.findComponent(AggregatePluginSettings)
  // useAggregatePlugin 内含 useMessage，只能在组件 setup 里调——测试经 UI 驱动
  await w.get('input[placeholder="zplayer-aggregate.js"]').setValue('my-plugin.js')
  await flushPromises()
  const emitted = comp.emitted('aggregateChange')!
  expect(emitted[emitted.length - 1]).toEqual([{ enabled: false, filename: 'my-plugin.js' }])
  w.unmount()
})

it('单例跨组件共享：另一组件（模拟 SyncSettings）loadIfEnabled 触发拉取', async () => {
  const store = useSettingStore()
  store.updateAggregatePlugin({ enabled: true })
  store.webdavConfig = { url: 'https://dav.example.com', username: 'u', password: 'p', syncPassword: '', remotePath: '/zplayer-sync' }
  resetAggregatePluginForTest()
  mockLoad.mockResolvedValue({
    added: { novel: 1, comic: 0, video: 2, live: 0, music: 0 },
    total: { novel: 1, comic: 0, video: 2, live: 0, music: 0 },
    skipped: { novel: 0, comic: 0, video: 0, live: 0, music: 0 },
  } as any)
  const w = mount(Harness)
  await flushPromises()
  // 探针组件在 setup 里取 composable（useMessage 需组件上下文 + provider），
  // 模拟 SyncSettings 侧跨组件调用同一单例
  let probeApi: ReturnType<typeof useAggregatePlugin> | null = null
  const Probe = defineComponent({
    setup() {
      probeApi = useAggregatePlugin()
      return () => h('div', { class: 'probe' })
    },
  })
  const ProbeHarness = defineComponent({
    setup: () => () => h(NMessageProvider, null, { default: () => h(Probe) }),
  })
  const ph = mount(ProbeHarness)
  await flushPromises()
  await probeApi!.loadIfEnabled()
  expect(mockLoad).toHaveBeenCalledTimes(1)
  ph.unmount()
  w.unmount()
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/desktop-ui && npx vitest run src/components/settings/AggregatePluginSettings.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 useAggregatePlugin.ts**

```ts
// 聚合插件模块单例（2026-11-20 整合 spec §4.4）：AggregatePluginSettings（内容源 hub）
// 与 SyncSettings（同步与分享 hub，保存 WebDAV 后自动重拉）共享同一份状态与逻辑，
// 跨 hub 行为等价抽出前的同组件语义。逻辑逐行搬运自旧 SyncSettings 聚合块。
import { computed, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { useSettingStore } from '@zplayer/shared/video'
import { isWebDAVConfigured } from '@zplayer/shared/core'
import { useNovelSourceHealth } from '@zplayer/shared/novel'
import { useComicSourceHealth } from '@zplayer/shared/comic'
import { DEFAULT_AGGREGATE_FILENAME, loadAggregatePlugin } from '@/utils/aggregate-plugin'

const enabled = ref(false)
const filename = ref(DEFAULT_AGGREGATE_FILENAME)
const loading = ref(false)
const message = ref('')
let initialized = false

/** 测试隔离：清单例初始化标志与状态 */
export function resetAggregatePluginForTest() {
  initialized = false
  enabled.value = false
  filename.value = DEFAULT_AGGREGATE_FILENAME
  loading.value = false
  message.value = ''
}

export function useAggregatePlugin() {
  const settingStore = useSettingStore()
  const toast = useMessage()
  if (!initialized) {
    enabled.value = settingStore.aggregatePlugin.enabled
    filename.value = settingStore.aggregatePlugin.filename || DEFAULT_AGGREGATE_FILENAME
    initialized = true
  }

  const lastText = computed(() => {
    const t = settingStore.aggregatePlugin.lastLoadedAt
    if (!t) return '从未加载'
    const diff = Date.now() - t
    if (diff < 60000) return '刚刚'
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
    return `${Math.floor(diff / 86400000)} 天前`
  })

  function toggle(value: boolean) {
    enabled.value = value
    settingStore.updateAggregatePlugin({ enabled: value })
    if (value && isWebDAVConfigured(settingStore.webdavConfig)) load()
  }

  async function save() {
    settingStore.updateAggregatePlugin({
      enabled: enabled.value,
      filename: filename.value.trim() || DEFAULT_AGGREGATE_FILENAME,
    })
    if (settingStore.aggregatePlugin.enabled && isWebDAVConfigured(settingStore.webdavConfig)) {
      await load()
      return
    }
    toast.success('聚合插件设置已保存')
  }

  async function load() {
    if (!isWebDAVConfigured(settingStore.webdavConfig)) {
      toast.error('请先配置 WebDAV 数据同步')
      return
    }
    loading.value = true
    message.value = ''
    try {
      const result = await loadAggregatePlugin(settingStore.webdavConfig, filename.value.trim() || DEFAULT_AGGREGATE_FILENAME)
      const a = result.added
      const t = result.total
      const text = `小说 +${a.novel}/${t.novel} · 漫画 +${a.comic}/${t.comic} · 视频 +${a.video}/${t.video} · 直播 +${a.live}/${t.live} · 音乐 +${a.music}/${t.music}`
      message.value = `导入成功：${text}（跳过 ${result.skipped.novel + result.skipped.comic + result.skipped.video + result.skipped.live + result.skipped.music} 个已存在）`
      toast.success(`导入成功：${text}`)
      if (a.novel > 0) {
        useNovelSourceHealth().checkAllInBackground()
          .catch(e => console.warn('[novel-health] post-import check failed:', e))
      }
      if (a.comic > 0) {
        useComicSourceHealth().checkAllInBackground()
          .catch(e => console.warn('[comic-health] post-import check failed:', e))
      }
    }
    catch (e: any) {
      message.value = e?.message || '导入失败'
      toast.error(`导入失败：${e?.message || '未知错误'}`)
    }
    finally {
      loading.value = false
    }
  }

  /** 保存 WebDAV 配置后的自动重拉（旧 SyncSettings.saveWebDAVConfig 尾行语义） */
  async function loadIfEnabled() {
    if (settingStore.aggregatePlugin.enabled && isWebDAVConfigured(settingStore.webdavConfig)) await load()
  }

  return { enabled, filename, loading, message, lastText, toggle, save, load, loadIfEnabled }
}
```

- [ ] **Step 4: 实现 AggregatePluginSettings.vue**

UI 逐行搬运旧 SyncSettings 聚合 section（模板 536-559 行），套 settings-panel 壳：

```vue
<script setup lang="ts">
// 聚合插件 tab（内容源 hub）：UI 搬运自旧 SyncSettings 聚合块，状态/逻辑在
// useAggregatePlugin 模块单例（SyncSettings 保存 WebDAV 后跨 hub 触发重拉）。
// 实时快照经 aggregateChange 上报 → Settings.vue 合并进 config-qr 载荷。
import { watch } from 'vue'
import { NButton, NInput, NSwitch } from 'naive-ui'
import { useAggregatePlugin } from '@/composables/useAggregatePlugin'
import type { AggregateTransferInput } from './config-transfer'

defineOptions({ name: 'AggregatePluginSettings' })

const emit = defineEmits<{ aggregateChange: [snapshot: AggregateTransferInput] }>()

const { enabled, filename, loading, message, lastText, toggle, save, load } = useAggregatePlugin()

watch([enabled, filename], () => {
  emit('aggregateChange', { enabled: enabled.value, filename: filename.value })
}, { immediate: true })
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">聚合插件</h2>
    <section class="setting-section">
      <div class="set-row">
        <span class="set-text">自动加载</span>
        <n-switch :value="enabled" @update:value="toggle" />
      </div>
      <div class="set-row">
        <span class="set-text">上次加载</span>
        <span class="set-val">{{ lastText }}</span>
      </div>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">文件名（放在 WebDAV remotePath 目录下）</label>
          <n-input v-model:value="filename" placeholder="zplayer-aggregate.js" />
        </div>
        <div class="form-actions">
          <n-button @click="save">保存设置</n-button>
          <n-button type="primary" :loading="loading" @click="load">重新拉取</n-button>
        </div>
      </div>
      <div v-if="message" class="set-hint" style="margin-top: 12px;">{{ message }}</div>
      <div class="set-hint">插件会在启动、回到前台、保存相关配置时自动拉取，并每 5 分钟主动检查一次（内容未变化时近零流量）；修改文件名后保存会立即重新拉取。</div>
      <div class="set-hint">构建产物来自私有仓库 zplayer-plugin：pnpm build 后上传 dist/zplayer-aggregate.js。</div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }
.setting-section { margin-bottom: 32px; }
.set-row { display: flex; align-items: center; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid var(--border); }
.set-text { font-size: 13px; color: var(--text-primary); }
.set-val { font-size: 13px; color: var(--text-secondary); font-weight: 500; font-variant-numeric: tabular-nums; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }
.webdav-form { display: flex; flex-direction: column; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.form-actions { display: flex; gap: 12px; margin-top: 4px; }
</style>
```

- [ ] **Step 5: config-transfer.ts 加类型**

在 `SyncTransferSnapshot` 定义后追加：

```ts
/** 聚合插件抽出后 SyncSettings 上报的核心快照（aggregatePlugin 改由 AggregatePluginSettings 上报） */
export type SyncCoreSnapshot = Omit<SyncTransferSnapshot, 'aggregatePlugin'>
```

- [ ] **Step 6: SyncSettings.vue 瘦身（精确删改）**

1. import 区：删 `DEFAULT_AGGREGATE_FILENAME, loadAggregatePlugin`（整行 18）、删 `useNovelSourceHealth`/`useComicSourceHealth` 两行（10-11）；加：
```ts
import { useAggregatePlugin } from '@/composables/useAggregatePlugin'
import type { SyncCoreSnapshot } from './config-transfer'
```
（`SyncTransferSnapshot` 的 import 改为 `SyncCoreSnapshot`；`buildTvPairingPayload` 保留。）
2. emit 声明改：`const emit = defineEmits<{ transferChange: [snapshot: SyncCoreSnapshot] }>()`
3. 删聚合块 script（33-98 行整段：`// === 聚合插件` 到 `loadAggregate` 函数结束），替换为：
```ts
// 聚合插件状态/逻辑已抽出到 useAggregatePlugin 单例（内容源 hub 的 AggregatePluginSettings
// 与本组件共享）；此处只消费 filename（TV 配对载荷）与 loadIfEnabled（保存 WebDAV 后重拉）。
const { filename: aggregateFilename, loadIfEnabled: loadAggregateIfEnabled } = useAggregatePlugin()
```
4. `saveWebDAVConfig` 尾行 `if (settingStore.aggregatePlugin.enabled) await loadAggregate()` 改为 `await loadAggregateIfEnabled()`
5. watch 快照（348-365 行）：依赖数组删 `aggregateEnabled, aggregateFilename`；emit 对象删 `aggregatePlugin` 行：
```ts
watch(
  [webdavUrl, webdavUsername, webdavPassword, webdavSyncPassword, webdavRemotePath,
    gistToken, gistGistId, gistSyncPassword],
  () => {
    emit('transferChange', {
      webdav: {
        url: webdavUrl.value,
        username: webdavUsername.value,
        password: webdavPassword.value,
        syncPassword: webdavSyncPassword.value,
        remotePath: webdavRemotePath.value,
      },
      github: { token: gistToken.value, gistId: gistGistId.value, syncPassword: gistSyncPassword.value },
    })
  },
  { immediate: true },
)
```
6. 删模板聚合 section（536-559 行 `<section class="setting-section"><h3 class="section-title">聚合插件</h3>…</section>` 整段）。
7. `isWebDAVConfigured` import 保留（webdavFormConfigured 仍用）。

- [ ] **Step 7: 跑测试确认通过 + 既有套件无回归**

Run: `cd packages/desktop-ui && npx vitest run src/components/settings/AggregatePluginSettings.test.ts && npx vitest run`
Expected: 新 3 例 PASS；全量绿（此时 Settings.vue 仍按旧 SyncTransferSnapshot 接 transferChange——TypeScript 层面 SyncSettings emit 类型变了但 Settings.vue 的 `syncTransfer = $event` 赋值会类型不匹配，vue-tsc 暂红，Task 4 修复；vitest 不做类型检查，运行绿）。

- [ ] **Step 8: Commit**

```bash
git add packages/desktop-ui/src/composables/useAggregatePlugin.ts packages/desktop-ui/src/components/settings/AggregatePluginSettings.vue packages/desktop-ui/src/components/settings/AggregatePluginSettings.test.ts packages/desktop-ui/src/components/settings/config-transfer.ts packages/desktop-ui/src/components/settings/SyncSettings.vue
git commit -m "refactor(settings): 聚合插件抽出为模块单例 composable + 独立 tab 组件——跨 hub 共享状态保 saveWebDAVConfig 自动重拉/TV 配对载荷语义；SyncSettings 瘦身只留 WebDAV/GitHub，快照改 SyncCoreSnapshot；3 例抽出回归（immediate 上报/实时跟进/单例跨组件 loadIfEnabled）" -- packages/desktop-ui/src/composables/useAggregatePlugin.ts packages/desktop-ui/src/components/settings/AggregatePluginSettings.vue packages/desktop-ui/src/components/settings/AggregatePluginSettings.test.ts packages/desktop-ui/src/components/settings/config-transfer.ts packages/desktop-ui/src/components/settings/SyncSettings.vue
```

---

### Task 4: Settings.vue 接线 content-sources hub + 快照合并 + 导航资源组

**Files:**
- Modify: `packages/desktop-ui/src/views/Settings.vue`
- Modify: `packages/desktop-ui/src/components/SettingsNav.vue`（navGroups 资源组）
- Test: `packages/desktop-ui/src/views/SettingsHubWiring.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

```ts
// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { setDesktopPlatform, resetDesktopPlatformForTest } from '@/platform/current'
import { createFakePlatform } from '../../test/fake-platform'

const mocks = vi.hoisted(() => ({ query: { section: 'tvbox' } as Record<string, string> }))
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, useRoute: () => ({ query: mocks.query }), useRouter: () => ({ push: vi.fn() }) }
})

import Settings from './Settings.vue'
import SettingsHub from '@/components/settings/SettingsHub.vue'
import { NMessageProvider } from 'naive-ui'
import { defineComponent, h } from 'vue'

// hub tab（TvboxSettings 等）用 useMessage，需 NMessageProvider 祖先
const Harness = defineComponent({
  setup: () => () => h(NMessageProvider, null, { default: () => h(Settings) }),
})

beforeEach(() => {
  setActivePinia(createPinia())
  setDesktopPlatform(createFakePlatform().platform)
  mocks.query = { section: 'tvbox' }
})
afterEach(() => resetDesktopPlatformForTest())

it('深链 ?section=tvbox 落 content-sources hub 的 tvbox tab', async () => {
  const w = mount(Harness)
  await flushPromises()
  const hub = w.findComponent(SettingsHub)
  expect(hub.exists()).toBe(true)
  expect(hub.props('hubId')).toBe('content-sources')
  expect(hub.props('initialTab')).toBe('tvbox')
  w.unmount()
})

it('旧 ?section=sources 深链同样落 hub', async () => {
  mocks.query = { section: 'sources' }
  const w = mount(Harness)
  await flushPromises()
  expect(w.findComponent(SettingsHub).props('initialTab')).toBe('sources')
  w.unmount()
})
```

注意：happy-dom 下 naive-ui 组件需 test-setup 的 matchMedia/ResizeObserver 桩（已有）。异步 tab 组件需 flushPromises 后才渲染。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/desktop-ui && npx vitest run src/views/SettingsHubWiring.test.ts`
Expected: FAIL（Settings.vue 尚未分发 hub）

- [ ] **Step 3: 改 Settings.vue**

script 区改动：
1. import 加：
```ts
import SettingsHub from '../components/settings/SettingsHub.vue'
import AggregatePluginSettings from '../components/settings/AggregatePluginSettings.vue'
import { resolveSettingsSection, resolveSettingsTab, isSectionAvailable, type SettingsSection } from './settings-sections'
import type { AggregateTransferInput, SyncCoreSnapshot, SyncTransferSnapshot } from '../components/settings/config-transfer'
```
（原 `resolveSettingsSection, isSectionAvailable` import 行替换为含 `resolveSettingsTab` 的版本；`DEFAULT_AGGREGATE_FILENAME` 保留。）
2. 快照 ref 重构（替换原 syncTransfer ref）：
```ts
const syncCore = ref<SyncCoreSnapshot>({
  webdav: {
    url: settingStore.webdavConfig.url,
    username: settingStore.webdavConfig.username,
    password: settingStore.webdavConfig.password,
    syncPassword: settingStore.webdavConfig.syncPassword || '',
    remotePath: settingStore.webdavConfig.remotePath || '/zplayer-sync',
  },
  github: {
    token: settingStore.githubConfig.token,
    gistId: settingStore.githubConfig.gistId,
    syncPassword: settingStore.githubConfig.syncPassword,
  },
})
const aggregateTransfer = ref<AggregateTransferInput>({
  enabled: settingStore.aggregatePlugin.enabled,
  filename: settingStore.aggregatePlugin.filename || DEFAULT_AGGREGATE_FILENAME,
})
/** config-qr 载荷形状不变：核心快照 + 聚合快照合并（两组件分属不同 hub） */
const syncTransfer = computed<SyncTransferSnapshot>(() => ({
  ...syncCore.value,
  aggregatePlugin: aggregateTransfer.value,
}))
```
（`computed` 加入 vue import。）
3. tab 导航（替换原 activeSection/watch/goSection 块）：
```ts
const activeSection = ref<SettingsSection>(availableSection(route.query.section) ?? 'appearance')
const tabOverride = ref<string | null>(null)
/** hub 初始 tab：导航覆盖优先，其次深链别名 */
const initialTab = computed(() => tabOverride.value ?? resolveSettingsTab(route.query.section))

watch(() => route.query.section, (s) => {
  tabOverride.value = null
  activeSection.value = availableSection(s) ?? activeSection.value
})

function goSection(section: string) {
  const resolved = availableSection(section)
  if (!resolved) return
  tabOverride.value = resolveSettingsTab(section)
  activeSection.value = resolved
}
```
4. `availableSection` 不变（resolveSettingsSection 已含别名）。

template 区：KeepAlive 内**最前**插入 hub 分支，原 sources 分支删除（已入 hub）：
```vue
<SettingsHub
  v-if="activeSection === 'content-sources'"
  hub-id="content-sources"
  :initial-tab="initialTab"
  @navigate="goSection"
  @aggregate-change="aggregateTransfer = $event"
/>
```
原 `<div v-if="activeSection === 'sources'"><SourceManager /></div>` 删除，其后分支 `v-if` 改 `v-else-if` 链不变；`SourceManager` import 删除。SyncSettings 分支的事件改 `@transfer-change="syncCore = $event"`。

- [ ] **Step 4: 改 SettingsNav.vue 资源组**

navGroups 资源组替换为：
```ts
{
  label: '资源',
  items: [
    { id: 'content-sources', label: '内容源', icon: ServerOutline },
  ],
},
```
（`ServerOutline` 已 import；删 `BugOutline` import 若仅此一处用——grep 确认，RuleDebug 的 icon 引用已随旧项删除。）

- [ ] **Step 5: 跑测试 + 全量 + typecheck**

Run: `cd packages/desktop-ui && npx vitest run && npx vue-tsc --noEmit`
Expected: 全量绿（含新 2 例）；typecheck 干净（Task 3 的类型暂红在此修复）。
SettingsNav.test 的「首页发现」用例不受影响；「播放设置」用例此时仍过（视频组未动）。

- [ ] **Step 6: Commit**

```bash
git add packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/views/SettingsHubWiring.test.ts packages/desktop-ui/src/components/SettingsNav.vue
git commit -m "feat(settings): content-sources hub 接线——深链别名直达 tab（tabOverride+initialTab 双通道）、config-qr 快照合并（SyncCore+Aggregate 两 hub 上报）、导航资源组收为内容源单项；2 例深链 wiring 测试，typecheck 回绿" -- packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/views/SettingsHubWiring.test.ts packages/desktop-ui/src/components/SettingsNav.vue
```

---

## Phase 2：同步与分享 + 扩展与集成 hub

### Task 5: sync-share hub（sync / config-qr / share）

**Files:**
- Modify: `packages/desktop-ui/src/views/settings-sections.ts`
- Modify: `packages/desktop-ui/src/views/settings-sections.test.ts`
- Modify: `packages/desktop-ui/src/views/Settings.vue`
- Modify: `packages/desktop-ui/src/components/SettingsNav.vue`

- [ ] **Step 1: 注册表 + 别名 + 白名单演进（settings-sections.ts）**

1. import 加 `ShareSocialOutline, QrCodeOutline`（@vicons/ionicons5）。
2. `SETTINGS_SECTIONS`：删 `'sync', 'config-qr', 'share'`，加 `'sync-share'`。
3. `SETTINGS_HUBS` 加：
```ts
'sync-share': [
  { id: 'sync', label: '数据同步', icon: CloudUploadOutline, component: () => import('../components/settings/SyncSettings.vue') },
  { id: 'config-qr', label: '配置二维码', icon: QrCodeOutline, component: () => import('../components/settings/ConfigQrSettings.vue') },
  { id: 'share', label: '扫码分享', icon: ShareSocialOutline, component: () => import('../components/settings/ShareSettings.vue'), requires: 'legacyServices' },
],
```
4. `SECTION_ALIASES` 加：
```ts
'sync': { section: 'sync-share', tab: 'sync' },
'config-qr': { section: 'sync-share', tab: 'config-qr' },
'share': { section: 'sync-share', tab: 'share' },
```
5. `SECTION_REQUIRES` 删 `share: 'legacyServices'`（已下沉 tab）。

- [ ] **Step 2: 测试演进（settings-sections.test.ts）**

「未迁移 id」用例的 `'appearance'` 保持；追加深链用例：
```ts
it('同步与分享旧 id 解析到 hub + tab', () => {
  for (const id of ['sync', 'config-qr', 'share']) {
    expect(resolveSettingsSection(id)).toBe('sync-share')
    expect(resolveSettingsTab(id)).toBe(id)
  }
})
it('share tab 依赖 legacyServices，hub 在 Tauri 仍显示', () => {
  const tabs = SETTINGS_HUBS['sync-share']!
  expect(isTabAvailable(tabs.find(t => t.id === 'share')!, tauriCaps)).toBe(false)
  expect(isSectionAvailable('sync-share', tauriCaps)).toBe(true)
})
```
原「独立项 capability」用例若引用 share 需移除（已无独立 share）。

- [ ] **Step 3: Settings.vue 分支替换**

删 `<SyncSettings v-else-if="activeSection === 'sync'" @transfer-change="syncCore = $event" />` 与 `<ConfigQrSettings ... />` 与 `<ShareSettings ... />` 三分支，替换为：
```vue
<SettingsHub
  v-else-if="activeSection === 'sync-share'"
  hub-id="sync-share"
  :initial-tab="initialTab"
  :tab-props="{ 'config-qr': { sync: syncTransfer, ai: aiTransfer, tmdbKey: tmdbTransfer } }"
  @navigate="goSection"
  @transfer-change="syncCore = $event"
/>
```
删 `SyncSettings`/`ConfigQrSettings`/`ShareSettings` 三个 import（SyncSettings 的 import 若被快照类型引用则保留 type import）。

- [ ] **Step 4: SettingsNav.vue 通用组**

通用组删 `sync`/`config-qr`/`share` 三项，在组首加：
```ts
{ id: 'sync-share', label: '同步与分享', icon: CloudUploadOutline },
```

- [ ] **Step 5: 跑测试 + typecheck**

Run: `cd packages/desktop-ui && npx vitest run && npx vue-tsc --noEmit`
Expected: 全绿。VideoDataSettings 的 `emit('navigate', 'sync')` 经 goSection 别名解析 → sync-share hub sync tab（手动验证路径：数据管理 → 数据同步按钮）。

- [ ] **Step 6: Commit**

```bash
git add packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/components/SettingsNav.vue
git commit -m "feat(settings): sync-share hub（数据同步/配置二维码/扫码分享）——config-qr 经 tabProps 注入合并快照，transfer-change 经 hub 转发；share 依赖下沉 tab 级（Tauri 隐藏 tab 不隐藏 hub）；旧三 id 别名直达" -- packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/components/SettingsNav.vue
```

---

### Task 6: integrations hub（ai / pan / emby / extension-bridge / news）

**Files:** 同 Task 5 四文件。

- [ ] **Step 1: 注册表 + 别名 + 白名单**

1. import 加 `SparklesOutline, CloudOutline, NewspaperOutline`（Emby 用已有 ServerOutline，插件用已有 ExtensionPuzzleOutline）。
2. `SETTINGS_SECTIONS`：删 `'ai', 'pan', 'emby', 'extension-bridge', 'news'`，加 `'integrations'`。
3. `SETTINGS_HUBS` 加：
```ts
'integrations': [
  { id: 'ai', label: 'AI 助手', icon: SparklesOutline, component: () => import('../components/settings/AiSettings.vue') },
  { id: 'pan', label: '网盘搜索', icon: CloudOutline, component: () => import('../components/settings/PanSettings.vue'), requires: 'legacyServices' },
  { id: 'emby', label: 'Emby', icon: ServerOutline, component: () => import('../components/settings/EmbySettings.vue') },
  { id: 'extension-bridge', label: '浏览器插件', icon: ExtensionPuzzleOutline, component: () => import('../components/settings/ExtensionBridgeSettings.vue'), requires: 'legacyServices' },
  { id: 'news', label: '新闻', icon: NewspaperOutline, component: () => import('../components/settings/NewsSettings.vue') },
],
```
4. `SECTION_ALIASES` 加五条（模式同 Task 5：`'ai': { section: 'integrations', tab: 'ai' }` …）。
5. `SECTION_REQUIRES` 删 `pan`/`extension-bridge`。

- [ ] **Step 2: 测试追加**

```ts
it('扩展与集成旧 id 解析到 hub + tab', () => {
  for (const id of ['ai', 'pan', 'emby', 'extension-bridge', 'news']) {
    expect(resolveSettingsSection(id)).toBe('integrations')
    expect(resolveSettingsTab(id)).toBe(id)
  }
})
it('Tauri 隐藏 pan/extension-bridge tab，hub 仍显示 3 tab', () => {
  const tabs = SETTINGS_HUBS['integrations']!
  expect(tabs.filter(t => isTabAvailable(t, tauriCaps)).map(t => t.id)).toEqual(['ai', 'emby', 'news'])
  expect(isSectionAvailable('integrations', tauriCaps)).toBe(true)
})
```

- [ ] **Step 3: Settings.vue 分支替换**

删 AiSettings/PanSettings/EmbySettings/ExtensionBridgeSettings/NewsSettings 五分支与 import，替换为：
```vue
<SettingsHub
  v-else-if="activeSection === 'integrations'"
  hub-id="integrations"
  :initial-tab="initialTab"
  @navigate="goSection"
  @ai-change="aiTransfer = $event"
/>
```

- [ ] **Step 4: SettingsNav.vue 通用组**

删 ai/pan/emby/extension-bridge/news 五项，加：
```ts
{ id: 'integrations', label: '扩展与集成', icon: ExtensionPuzzleOutline },
```

- [ ] **Step 5: 跑测试 + typecheck**

Run: `cd packages/desktop-ui && npx vitest run && npx vue-tsc --noEmit`
Expected: 全绿。NewsView/PanSearch 的旧深链（?section=news/pan）经别名落 hub（手动验证）。

- [ ] **Step 6: Commit**

```bash
git add packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/components/SettingsNav.vue
git commit -m "feat(settings): integrations hub（AI/网盘/Emby/浏览器插件/新闻）——ai-change 经 hub 转发保 config-qr 快照；pan/extension-bridge 依赖下沉 tab 级；旧五 id 别名直达" -- packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/components/SettingsNav.vue
```

---

## Phase 3：外观与首页 + 播放与元数据 + 磁力 + 阅读与数据 hub

### Task 7: appearance-home hub（appearance / wallpaper / home）

**Files:** 同 Task 5 四文件。

- [ ] **Step 1: 注册表 + 别名 + 白名单**

1. import 加 `ColorPaletteOutline, ImagesOutline, HomeOutline`。
2. `SETTINGS_SECTIONS`：删 `'appearance', 'wallpaper', 'home'`，加 `'appearance-home'`。**注意默认分区**：Settings.vue 的 `?? 'appearance'` 兜底改为 `?? 'appearance-home'`（Step 3）。
3. `SETTINGS_HUBS` 加：
```ts
'appearance-home': [
  { id: 'appearance', label: '外观主题', icon: ColorPaletteOutline, component: () => import('../components/settings/AppearanceSettings.vue') },
  { id: 'wallpaper', label: '壁纸', icon: ImagesOutline, component: () => import('../components/WallpaperSettings.vue'), requires: 'legacyServices' },
  { id: 'home', label: '首页', icon: HomeOutline, component: () => import('../components/settings/HomeSettings.vue') },
],
```
4. `SECTION_ALIASES` 加三条。
5. `SECTION_REQUIRES` 删 `wallpaper`。

- [ ] **Step 2: 测试追加 + 既有断言迁移**

```ts
it('外观与首页旧 id 解析到 hub + tab', () => {
  for (const id of ['appearance', 'wallpaper', 'home']) {
    expect(resolveSettingsSection(id)).toBe('appearance-home')
    expect(resolveSettingsTab(id)).toBe(id)
  }
})
```
原测试中所有 `resolveSettingsSection('appearance')` 断言改为 `'appearance-home'`；`isSectionAvailable('appearance', …)` 改为 `'appearance-home'`；「未迁移 id」用例改用 `'network'`。

- [ ] **Step 3: Settings.vue**

1. 默认兜底两处 `?? 'appearance'` → `?? 'appearance-home'`。
2. 删 AppearanceSettings/HomeSettings 分支与 import；wallpaper 内联 div 分支删除，替换为：
```vue
<SettingsHub
  v-else-if="activeSection === 'appearance-home'"
  hub-id="appearance-home"
  :initial-tab="initialTab"
  @navigate="goSection"
/>
```
3. WallpaperSettings import 删除（注册表懒加载接管）。

- [ ] **Step 4: SettingsNav.vue 通用组**

删 home/appearance/wallpaper 三项，组首加：
```ts
{ id: 'appearance-home', label: '外观与首页', icon: ColorPaletteOutline },
```

- [ ] **Step 5: 跑测试 + typecheck**

Run: `cd packages/desktop-ui && npx vitest run && npx vue-tsc --noEmit`
Expected: 全绿。AppearanceSettings.test 不受影响（组件级测试）。SettingsNav.test「首页发现」用例须更新：`modelValue: 'appearance'` → `'appearance-home'`，且 `toContain('首页')` 断言改 `toContain('外观与首页')`（「首页」已入 hub tab，不再是导航项）。

- [ ] **Step 6: Commit**

```bash
git add packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/components/SettingsNav.vue packages/desktop-ui/src/components/SettingsNav.test.ts
git commit -m "feat(settings): appearance-home hub（外观主题/壁纸/首页）——默认分区兜底改 appearance-home，壁纸依赖下沉 tab 级；旧三 id 别名直达" -- packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/components/SettingsNav.vue packages/desktop-ui/src/components/SettingsNav.test.ts
```

---

### Task 8: playback-meta hub（playback / tmdb）+ magnet hub（torrent / magnet-search）

**Files:** 同 Task 5 四文件 + `SettingsNav.test.ts`。

- [ ] **Step 1: 注册表 + 别名 + 白名单**

1. import 加 `PlayCircleOutline, KeyOutline, CloudDownloadOutline, SearchOutline`。
2. `SETTINGS_SECTIONS`：删 `'playback', 'tmdb', 'torrent', 'magnet-search'`，加 `'playback-meta', 'magnet'`。
3. `SETTINGS_HUBS` 加：
```ts
'playback-meta': [
  { id: 'playback', label: '播放设置', icon: PlayCircleOutline, component: () => import('../components/settings/PlaybackSettings.vue') },
  { id: 'tmdb', label: 'TMDB 配置', icon: KeyOutline, component: () => import('../components/settings/TmdbSettings.vue') },
],
'magnet': [
  { id: 'torrent', label: '磁力下载', icon: CloudDownloadOutline, component: () => import('../components/settings/TorrentSettings.vue'), requires: 'legacyServices' },
  { id: 'magnet-search', label: '磁力搜索', icon: SearchOutline, component: () => import('../components/settings/MagnetSearchSettings.vue') },
],
```
4. `SECTION_ALIASES` 加四条。
5. `SECTION_REQUIRES` 删 `torrent`。

- [ ] **Step 2: 测试追加 + 迁移**

```ts
it('播放/磁力旧 id 解析到 hub + tab', () => {
  expect(resolveSettingsSection('playback')).toBe('playback-meta')
  expect(resolveSettingsTab('tmdb')).toBe('tmdb')
  expect(resolveSettingsSection('torrent')).toBe('magnet')
  expect(resolveSettingsTab('magnet-search')).toBe('magnet-search')
})
it('Tauri 磁力 hub 只剩磁力搜索 tab', () => {
  const tabs = SETTINGS_HUBS['magnet']!
  expect(tabs.filter(t => isTabAvailable(t, tauriCaps)).map(t => t.id)).toEqual(['magnet-search'])
  expect(isSectionAvailable('magnet', tauriCaps)).toBe(true)
})
```
原「hides six legacy-dependent sections」用例改为 tab 级断言（torrent 不再是独立 section）：从 gated 列表删 `'torrent'`，补 `isTabAvailable(SETTINGS_HUBS['magnet']!.find(t => t.id === 'torrent')!, tauriCaps) === false`。

- [ ] **Step 3: Settings.vue**

删 PlaybackSettings/TmdbSettings/TorrentSettings/MagnetSearchSettings 四分支与 import，替换为：
```vue
<SettingsHub
  v-else-if="activeSection === 'playback-meta'"
  hub-id="playback-meta"
  :initial-tab="initialTab"
  @navigate="goSection"
  @tmdb-change="tmdbTransfer = $event"
/>
<SettingsHub
  v-else-if="activeSection === 'magnet'"
  hub-id="magnet"
  :initial-tab="initialTab"
  @navigate="goSection"
/>
```

- [ ] **Step 4: SettingsNav.vue 视频组 + 测试更新**

视频组替换为：
```ts
{
  label: '视频',
  items: [
    { id: 'playback-meta', label: '播放与元数据', icon: PlayCircleOutline },
    { id: 'magnet', label: '磁力', icon: CloudDownloadOutline },
    { id: 'video-data', label: '数据管理', icon: FilmOutline },
  ],
},
```
SettingsNav.test「点击条目仍向父级同步 section」用例：找「播放与元数据」项，断言 emit `['playback-meta']`（原断言 `['playback']` 失效）。

- [ ] **Step 5: 跑测试 + typecheck**

Run: `cd packages/desktop-ui && npx vitest run && npx vue-tsc --noEmit`
Expected: 全绿。MagnetSearch 视图旧深链 ?section=magnet-search 经别名落 magnet hub（手动验证）。

- [ ] **Step 6: Commit**

```bash
git add packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/components/SettingsNav.vue packages/desktop-ui/src/components/SettingsNav.test.ts
git commit -m "feat(settings): playback-meta hub（播放设置/TMDB）+ magnet hub（磁力下载/搜索）——tmdb-change 经 hub 转发保 config-qr 快照；torrent 依赖下沉 tab 级（Tauri 磁力 hub 单 tab）；导航测试随 canonical id 更新" -- packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/components/SettingsNav.vue packages/desktop-ui/src/components/SettingsNav.test.ts
```

---

### Task 9: novel-reader hub（novel / novel-data）

**Files:** 同 Task 5 四文件。

- [ ] **Step 1: 注册表 + 别名 + 白名单**

1. import 加 `BookOutline, FolderOpenOutline`。
2. `SETTINGS_SECTIONS`：删 `'novel', 'novel-data'`，加 `'novel-reader'`。
3. `SETTINGS_HUBS` 加：
```ts
'novel-reader': [
  { id: 'novel', label: '阅读设置', icon: BookOutline, component: () => import('../components/settings/NovelSettings.vue') },
  { id: 'novel-data', label: '数据管理', icon: FolderOpenOutline, component: () => import('../components/settings/NovelDataSettings.vue') },
],
```
4. `SECTION_ALIASES` 加两条。

- [ ] **Step 2: 测试追加**

```ts
it('小说旧 id 解析到 hub + tab', () => {
  expect(resolveSettingsSection('novel')).toBe('novel-reader')
  expect(resolveSettingsTab('novel-data')).toBe('novel-data')
})
```

- [ ] **Step 3: Settings.vue**

删 NovelSettings/NovelDataSettings 分支与 import，替换为：
```vue
<SettingsHub
  v-else-if="activeSection === 'novel-reader'"
  hub-id="novel-reader"
  :initial-tab="initialTab"
  @navigate="goSection"
/>
```

- [ ] **Step 4: SettingsNav.vue 小说组**

```ts
{
  label: '小说',
  items: [
    { id: 'novel-reader', label: '阅读与数据', icon: BookOutline },
  ],
},
```

- [ ] **Step 5: 跑测试 + typecheck**

Run: `cd packages/desktop-ui && npx vitest run && npx vue-tsc --noEmit`
Expected: 全绿。此时 SETTINGS_SECTIONS 恰为 13 个 canonical id。

- [ ] **Step 6: Commit**

```bash
git add packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/components/SettingsNav.vue
git commit -m "feat(settings): novel-reader hub（阅读设置/数据管理）对齐音乐播放与数据先例——白名单收口 13 canonical id，旧两 id 别名直达" -- packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/components/SettingsNav.vue
```

---

## Phase 4：收口 + 全量回归

### Task 10: 导航审计 + 深链消费方 canonical 化 + 死组件清理

**Files:**
- Modify: `packages/desktop-ui/src/components/Sidebar.vue:169`（sources → content-sources）
- Modify: `packages/desktop-ui/src/router/index.js:13`（/sources 重定向目标）
- Modify: `packages/desktop-ui/src/components/home/`（Home 空态备选卡 target，app-core/views/Home.vue:306-307）
- Delete: `packages/desktop-ui/src/components/settings/DiscoverSettings.vue`
- Test: `packages/desktop-ui/src/views/settings-sections.test.ts`（26 例深链回归）

- [ ] **Step 1: 26 例深链全量回归测试（先写，确认现有别名表已覆盖）**

settings-sections.test.ts 追加：

```ts
describe('26 旧深链全量回归（永久兼容）', () => {
  const cases: [string, string, string | null][] = [
    ['sources', 'content-sources', 'sources'],
    ['rule-debug', 'content-sources', 'rule-debug'],
    ['tvbox', 'content-sources', 'tvbox'],
    ['aggregate-plugin', 'content-sources', 'aggregate-plugin'],
    ['home', 'appearance-home', 'home'],
    ['appearance', 'appearance-home', 'appearance'],
    ['wallpaper', 'appearance-home', 'wallpaper'],
    ['sync', 'sync-share', 'sync'],
    ['config-qr', 'sync-share', 'config-qr'],
    ['share', 'sync-share', 'share'],
    ['ai', 'integrations', 'ai'],
    ['pan', 'integrations', 'pan'],
    ['emby', 'integrations', 'emby'],
    ['extension-bridge', 'integrations', 'extension-bridge'],
    ['news', 'integrations', 'news'],
    ['playback', 'playback-meta', 'playback'],
    ['tmdb', 'playback-meta', 'tmdb'],
    ['torrent', 'magnet', 'torrent'],
    ['magnet-search', 'magnet', 'magnet-search'],
    ['novel', 'novel-reader', 'novel'],
    ['novel-data', 'novel-reader', 'novel-data'],
    ['shortcuts', 'shortcuts', null],
    ['network', 'network', null],
    ['video-data', 'video-data', null],
    ['music', 'music', null],
    ['cache', 'cache', null],
    ['about', 'about', null],
  ]
  it.each(cases)('?section=%s → %s / %s', (old, section, tab) => {
    expect(resolveSettingsSection(old)).toBe(section)
    expect(resolveSettingsTab(old)).toBe(tab)
  })
  it('13 canonical id 恒等解析', () => {
    expect(SETTINGS_SECTIONS).toHaveLength(13)
    for (const id of SETTINGS_SECTIONS) expect(resolveSettingsSection(id)).toBe(id)
  })
})
```

Run: `cd packages/desktop-ui && npx vitest run src/views/settings-sections.test.ts`
Expected: PASS（别名表已在前序任务建全）。

- [ ] **Step 2: 深链消费方 canonical 化（别名仍兜底，改的是清晰度）**

1. `Sidebar.vue:169`：`'/settings?section=sources'` → `'/settings?section=content-sources'`
2. `router/index.js:13`：`redirect: '/settings?section=sources'` → `'/settings?section=content-sources'`
3. `app-core/views/Home.vue` onboardSecondaryLinks：`'/settings?section=tvbox'` → `'/settings?section=content-sources&tab=tvbox'`？**不改**——Home 的 target 经 zplayer-nav 派发，Settings.vue 只读 `section` query。保持 `?section=tvbox`（别名直达 tab，已验证）。同理 `?section=sync` 保持。
4. NewsView/MagnetSearch/PanSearch/TopBarUpdate 的旧 id 保持（别名永久兜底，spec §4.2 机会主义原则：只改 sources 两处高频入口）。

- [ ] **Step 3: 删死组件**

```bash
git rm packages/desktop-ui/src/components/settings/DiscoverSettings.vue
```
先 grep 确认零引用：`grep -rn "DiscoverSettings" packages apps --include="*.vue" --include="*.ts" | grep -v node_modules`（应只剩自身）。

- [ ] **Step 4: 导航 13 项审计测试（SettingsNav.test.ts 追加）**

```ts
it('整合后导航 13 项（full capability）', () => {
  setDesktopPlatform(createFakePlatform().platform)
  const w = mount(SettingsNav, { props: { modelValue: 'appearance-home' }, global: { stubs: { Icon: true } } })
  expect(w.findAll('.nav-item')).toHaveLength(13)
  expect(w.text()).toContain('内容源')
  expect(w.text()).toContain('同步与分享')
  expect(w.text()).toContain('扩展与集成')
  expect(w.text()).not.toContain('源诊断')
  w.unmount()
})
```
注意：createFakePlatform 默认 capabilities 全 true（含 legacyServices/globalShortcuts/videoCache）；若 fake 默认不同，用 overrides 补齐。

- [ ] **Step 5: 全量门禁**

Run:
```bash
cd packages/desktop-ui && npx vitest run && npx vue-tsc --noEmit
cd ../app-core && npx vitest run
cd ../../apps/tv && npx vue-tsc --noEmit
```
Expected: desktop-ui 全绿（基线 331 + 新增）、app-core 14/14、两 typecheck 干净。

- [ ] **Step 6: Commit**

```bash
git add packages/desktop-ui/src/components/Sidebar.vue packages/desktop-ui/src/router/index.js packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/components/SettingsNav.test.ts
git commit -m "feat(settings): 整合收口——26 旧深链全量回归（it.each 27 例）+ 13 canonical 恒等断言 + 导航 13 项审计；Sidebar//sources 重定向 canonical 化（别名永久兜底其余消费方）；删死组件 DiscoverSettings" -- packages/desktop-ui/src/components/Sidebar.vue packages/desktop-ui/src/router/index.js packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/components/SettingsNav.test.ts
```
（DiscoverSettings 的删除经 git rm 已暂存，随本 commit 一并提交。）

---

### Task 11: 手动验收 + 文档收口

- [ ] **Step 1: Electron 手动验收清单**

`pnpm dev:desktop`，逐项过：
1. 导航 13 项，7 个 hub 点开 tab 齐全，pill active 渐变跟随主题色。
2. 内容源 hub：源管理 CRUD 正常；TVBox tab 即上一轮还原的导入页；聚合插件 tab 保存/重拉正常；源诊断正常。
3. **跨 hub 耦合**：同步与分享 → 保存 WebDAV 配置 → 聚合插件自动重拉（内容源 hub 未访问过也要触发——单例 composable）；TV 配对载荷含聚合文件名。
4. **config-qr**：同步与分享 hub 改 WebDAV 表单（不保存）→ 配置二维码 tab 生成载荷含未保存值；扩展 hub 改 AI 表单、播放 hub 改 TMDB key 同样进载荷。
5. 深链：地址栏 `/settings?section=tvbox` 直达内容源 hub TVBox tab；`?section=torrent` 直达磁力 hub 下载 tab。
6. hub 内导航：源诊断 → 「去源管理」按钮切到源管理 tab；数据管理 → 「数据同步」按钮跳同步与分享 hub。
7. KeepAlive：hub 内填一半表单 → 切别的 section → 切回，表单值仍在。
8. 换主题色（琥珀金/天空蓝）：pill active 渐变与文字色（on-primary）正确。

- [ ] **Step 2: Tauri 壳验收（capability）**

`pnpm dev:desktop-tauri`（或对应命令）：内容源 hub 无 TVBox tab；扩展 hub 只剩 AI/Emby/新闻；磁力 hub 只剩搜索；外观 hub 无壁纸；同步 hub 无扫码分享；全局快捷键整项隐藏（若 globalShortcuts=false）。深链 ?section=tvbox 回退内容源首个可用 tab。

- [ ] **Step 3: 文档收口**

1. spec 文档状态改「已实施」。
2. OD 原型帧（tvbox-import.html / home-empty-state.html 的 rail）标注「整合前形态，落地以 SettingsNav 为准」——在 `docs/ui-ux-design/` 对应位置加注释（若目录已删则跳过，记录于 spec 附录）。
3. CLAUDE.md 若有设置 section 清单描述则更新（grep `settings-sections` 确认）。

- [ ] **Step 4: Commit**

```bash
git add docs/superpowers/specs/2026-11-20-settings-consolidation-design.md
git commit -m "docs: 设置页整合 spec 标记已实施——Electron/Tauri 手动验收清单过毕（跨 hub 聚合重拉/config-qr 未保存快照/深链直达/KeepAlive/capability tab 级）" -- docs/superpowers/specs/2026-11-20-settings-consolidation-design.md
```

---

## 自审记录

- **spec 覆盖**：§2 目标树 13 项 → Task 1-9 注册表/导航；§4.1 容器 → Task 2；§4.2 别名 → Task 1/10；§4.3 KeepAlive → Task 2 测试 + Task 11 验收 7；§4.4 聚合抽出+快照 → Task 3/4/5/6/8；§4.5 导航+死组件 → Task 4-10；§4.6 测试 → 各 Task + Task 10 全量回归；§5 四阶段 → P1-P4；§7 验收 → Task 11。无遗漏。
- **类型一致性**：`SyncCoreSnapshot`（Task 3 定义）在 SettingsHub/Settings.vue/SyncSettings 三处引用一致；`aggregateChange`/`aggregate-change` 遵循 Vue emit camelCase → template kebab-case 约定；`resolveSettingsTab` 返回 `string | null` 与 hub `initialTab?: string | null` 匹配。
- **占位符**：无 TBD/TODO；每个代码步含完整代码或精确 old→new 行号。