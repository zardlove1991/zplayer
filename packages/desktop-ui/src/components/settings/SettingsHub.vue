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
        @click="active = t.id"
      >
        <n-icon :size="14"><component :is="t.icon" /></n-icon>
        <span>{{ t.label }}</span>
      </button>
    </div>
    <div class="hub-body">
      <!-- :key 必须显式绑 tab id：v-if 分支会被编译出静态 key:0，所有 tab 共享同一
           KeepAlive 缓存键，切 tab 时激活错缓存实例（deactivate is not a function）。 -->
      <KeepAlive>
        <component
          :is="activeComponent"
          :key="active"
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
