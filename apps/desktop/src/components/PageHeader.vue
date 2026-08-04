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
      <p v-if="kicker" class="page-kicker">{{ kicker }}</p>
      <h1 class="page-title">{{ title }}</h1>
      <p v-if="description" class="page-desc">{{ description }}</p>
    </div>
    <div v-if="$slots.side" class="page-header-side">
      <slot name="side" />
    </div>
  </header>
</template>

<style scoped>
.page-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 18px;
}
.page-header-copy {
  min-width: 0;
}
.page-kicker {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
}
.page-title {
  margin: 0 0 6px;
  font-size: 26px;
  font-weight: 800;
  letter-spacing: 0;
}
.page-desc {
  margin: 0;
  font-size: 13px;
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
