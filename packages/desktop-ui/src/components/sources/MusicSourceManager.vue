<script setup lang="ts">
import { computed } from 'vue'
import { NEmpty, NTag } from 'naive-ui'
import { getAllMusicPlatforms, useMusicPluginStore } from '@zplayer/shared/music'

const pluginStore = useMusicPluginStore()

const enabledBuiltinKeys = computed(() => new Set(pluginStore.enabledBuiltinKeys))
const platforms = computed(() => getAllMusicPlatforms().map(p => ({
  ...p,
  builtin: enabledBuiltinKeys.value.has(p.source),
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
        <span class="sm-stat"><b>{{ stats.builtin }}</b> 插件启用平台</span>
        <span class="sm-stat"><b>{{ stats.plugin }}</b> 插件平台</span>
        <span class="sm-stat"><b>{{ stats.enabled }}/{{ stats.installed }}</b> 已启用插件</span>
      </div>
    </div>

    <div class="set-hint">音乐平台由聚合插件启用或安装。</div>

    <!-- 平台列表 -->
    <div v-if="platforms.length" class="sm-list">
      <div v-for="p in platforms" :key="p.source" class="sm-row">
        <div class="sm-row-main">
          <span class="sm-name">{{ p.name }}</span>
          <n-tag size="small" :bordered="false" :color="{ color: p.builtin ? 'color-mix(in srgb, #38bdf8 14%, transparent)' : 'color-mix(in srgb, #f59e0b 14%, transparent)', textColor: p.builtin ? '#38bdf8' : '#f59e0b' }">
            {{ p.builtin ? '插件启用' : '插件平台' }}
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
