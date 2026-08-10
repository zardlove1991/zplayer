<script setup lang="ts">
import { computed } from 'vue'
import { NButton, NEmpty, NTag } from 'naive-ui'
import { ExtensionPuzzleOutline } from '@vicons/ionicons5'
import { getAllMusicPlatforms, BUILTIN_MUSIC_SOURCES, useMusicPluginStore } from '@zplayer/shared/music'

const emit = defineEmits<{ (e: 'go', section: string): void }>()

const pluginStore = useMusicPluginStore()

// 空壳模式（默认）：内置源关闭，所有音乐平台均由聚合插件/用户插件提供
const includeDefaultSources = __INCLUDE_DEFAULT_SOURCES__

const platforms = computed(() => getAllMusicPlatforms().map(p => ({
  ...p,
  builtin: includeDefaultSources && (BUILTIN_MUSIC_SOURCES as readonly string[]).includes(p.source),
})))

const stats = computed(() => ({
  builtin: platforms.value.filter(p => p.builtin).length,
  plugin: platforms.value.filter(p => !p.builtin).length,
  installed: pluginStore.plugins.length,
  enabled: pluginStore.enabledPlugins.length,
}))
</script>

<template>
  <div class="source-manager">
    <!-- 统计 + 操作 -->
    <div class="sm-header">
      <div class="sm-stats">
        <span class="sm-stat"><b>{{ stats.builtin }}</b> 内置平台</span>
        <span class="sm-stat"><b>{{ stats.plugin }}</b> 插件平台</span>
        <span class="sm-stat"><b>{{ stats.enabled }}/{{ stats.installed }}</b> 已启用插件</span>
      </div>
      <div class="sm-actions">
        <n-button size="small" type="primary" @click="emit('go', 'music-plugin')">
          <template #icon><n-icon :size="14"><ExtensionPuzzleOutline /></n-icon></template>
          管理音乐插件
        </n-button>
      </div>
    </div>

    <div class="set-hint">{{ includeDefaultSources ? '内置平台随应用提供（网易云/酷我/酷狗/QQ/咪咕/B站/千千）；插件平台由聚合插件自动安装，可在「音乐插件」里启用/禁用/删除。' : '内置源已关闭（空壳版）：所有音乐平台均由聚合插件自动安装，可在「音乐插件」里启用/禁用/删除。' }}</div>

    <!-- 平台列表 -->
    <div v-if="platforms.length" class="sm-list">
      <div v-for="p in platforms" :key="p.source" class="sm-row">
        <div class="sm-row-main">
          <span class="sm-name">{{ p.name }}</span>
          <n-tag size="small" :bordered="false" :color="{ color: p.builtin ? 'color-mix(in srgb, #38bdf8 14%, transparent)' : 'color-mix(in srgb, #f59e0b 14%, transparent)', textColor: p.builtin ? '#38bdf8' : '#f59e0b' }">
            {{ p.builtin ? '内置平台' : '插件平台' }}
          </n-tag>
          <span class="sm-key">{{ p.source }}</span>
        </div>
      </div>
    </div>
    <n-empty v-else description="暂无音乐平台" size="small" style="padding: 32px 0;" />
  </div>
</template>

<style scoped>
.source-manager { padding: 4px 0 8px; }
.sm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.sm-stats { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.sm-stat { font-size: 12px; color: var(--text-secondary); }
.sm-stat b { color: var(--text-primary); font-size: 14px; font-variant-numeric: tabular-nums; }
.sm-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.sm-list { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
.sm-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.sm-row-main { display: flex; align-items: center; gap: 8px; min-width: 0; }
.sm-name { font-size: 13px; font-weight: 600; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sm-key { font-size: 11px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 220px; }
</style>