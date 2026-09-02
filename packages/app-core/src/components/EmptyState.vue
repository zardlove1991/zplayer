<script setup lang="ts">
import { NIcon } from 'naive-ui'

// 空态组件（原 desktop 独有，tv 用裸 n-empty）。期 2 统一：两端共用本组件，
// CSS 变量（--text-*/--font-display/--text-h3）两端 style.css 均已定义。
interface Props {
  icon?: any
  title: string
  hint?: string
  actionLabel?: string
  actionHandler?: () => void
}

defineProps<Props>()
</script>

<template>
  <div class="empty-state">
    <n-icon v-if="icon" :component="icon" size="44" class="empty-icon" />
    <h3 class="empty-title">{{ title }}</h3>
    <p v-if="hint" class="empty-hint">{{ hint }}</p>
    <button v-if="actionLabel && actionHandler" class="btn-primary" data-tv-focus @click="actionHandler">
      {{ actionLabel }}
    </button>
  </div>
</template>

<style scoped>
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 56px 24px;
  text-align: center;
  color: var(--text-secondary);
  gap: 10px;
}
.empty-icon {
  color: var(--text-muted);
}
.empty-title {
  font-family: var(--font-display);
  font-size: var(--text-h3);
  font-weight: 600;
  color: var(--text-primary);
  margin: 0;
}
.empty-hint {
  font-size: 13px;
  max-width: 340px;
  line-height: 1.6;
  margin: 0;
}
</style>
