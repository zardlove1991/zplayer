<!-- 极简构建设置页：仅四个分区（视频源 / 播放 / 外观 / 关于），
     与全量 Settings.vue 的 hub 体系无关，深链 ?section= 由 resolveMinimalSettingsSection 归一。 -->
<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import Sources from './Sources.vue'
import PlaybackSettings from '../components/settings/PlaybackSettings.vue'
import AppearanceSettings from '../components/settings/AppearanceSettings.vue'
import AboutSettings from '../components/settings/AboutSettings.vue'
import { MINIMAL_SETTINGS_SECTIONS, resolveMinimalSettingsSection, type MinimalSettingsSection } from './settings-minimal-sections'

defineOptions({ name: 'Settings' })

const route = useRoute()

// 极简构建版本号由构建期注入；缺省时 AboutSettings 回退当前运行版本。
const appVersion = import.meta.env.VITE_APP_VERSION as string | undefined

const SECTION_LABELS: Record<MinimalSettingsSection, string> = {
  'content-sources': '视频源',
  'playback': '播放',
  'appearance': '外观',
  'about': '关于',
}
const sections = MINIMAL_SETTINGS_SECTIONS.map(id => ({ id, label: SECTION_LABELS[id] }))

const active = ref<MinimalSettingsSection>(resolveMinimalSettingsSection(route.query.section))

// 深链同步（/sources 重定向即走这里）：query 变化时切换分区。
watch(() => route.query.section, (value) => {
  active.value = resolveMinimalSettingsSection(value)
})
</script>

<template>
  <div class="settings-page -no-drag">
    <aside class="settings-sidebar">
      <nav class="settings-nav">
        <div
          v-for="item in sections"
          :key="item.id"
          class="nav-item"
          :class="{ active: active === item.id }"
          @click="active = item.id"
        >
          <span class="nav-label">{{ item.label }}</span>
        </div>
      </nav>
    </aside>

    <main class="settings-main">
      <Sources v-if="active === 'content-sources'" embedded />
      <PlaybackSettings v-else-if="active === 'playback'" />
      <AppearanceSettings v-else-if="active === 'appearance'" />
      <AboutSettings v-else :show-updater="false" :version="appVersion" app-name="ZPlayer Lite" />
    </main>
  </div>
</template>

<style scoped>
/* 两栏骨架与导航项沿用全量设置页的 class / 视觉 token（宽度、active 渐变同款）。 */
.settings-page {
  display: flex;
  gap: 20px;
  padding: 20px 26px;
  height: 100%;
  overflow: hidden;
}
.settings-sidebar {
  width: 192px;
  flex-shrink: 0;
  overflow-y: auto;
}
.settings-main {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
}
.settings-nav {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 4px 6px 4px 2px;
}
.nav-item {
  display: flex;
  align-items: center;
  height: 34px;
  padding: 0 12px;
  border-radius: 8px;
  cursor: pointer;
  color: var(--text-secondary);
  transition: background var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out),
    box-shadow var(--duration-fast) var(--ease-out);
}
.nav-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.nav-item.active {
  background: var(--accent-gradient);
  color: var(--on-primary, #fff);
  box-shadow: 0 6px 20px var(--accent-glow);
}
.nav-label { font-size: 13px; font-weight: 500; }
.nav-item.active .nav-label { font-weight: 600; }
</style>