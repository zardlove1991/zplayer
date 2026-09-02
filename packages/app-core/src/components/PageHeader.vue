<script setup lang="ts">
withDefaults(defineProps<{
  kicker?: string
  title: string
  description?: string
}>(), {
  kicker: '',
  description: '',
})
</script>

<template>
  <header class="page-header">
    <div class="page-header-copy">
      <template v-if="kicker">
        <span class="page-kicker">{{ kicker }}</span>
        <span class="page-sep">/</span>
      </template>
      <h1 class="page-title">{{ title }}</h1>
      <template v-if="description">
        <span class="page-sep page-sep-dot">·</span>
        <p class="page-desc">{{ description }}</p>
      </template>
    </div>
    <div v-if="$slots.side" class="page-header-side">
      <slot name="side" />
    </div>
  </header>
</template>

<style scoped>
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 12px;
}
.page-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.page-kicker {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
}
.page-sep {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.page-title {
  flex-shrink: 0;
  margin: 0;
  font-family: var(--font-display);
  font-size: 18px;
  /* --tracking-tighter 仅 desktop 定义；TV 缺省时回退同值，两端视觉一致 */
  letter-spacing: var(--tracking-tighter, -0.02em);
  color: var(--text-primary);
}
.page-desc {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--text-secondary);
}
.page-header-side {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}
</style>
