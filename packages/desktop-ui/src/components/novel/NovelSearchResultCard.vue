<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { NIcon } from 'naive-ui'
import { BookOutline, LayersOutline } from '@vicons/ionicons5'
import { normalizeNovelStatus, type MergedSearchResult } from '@zplayer/shared/novel'
import { resolveImageSrc } from '@/composables/useFetchImage'

const props = defineProps<{
  result: MergedSearchResult
  siteNames: Record<string, string>
}>()

const emit = defineEmits<{
  open: [result: MergedSearchResult]
}>()

const coverFailed = shallowRef(false)

const coverSrc = computed(() => {
  if (!props.result.coverUrl || coverFailed.value) return ''
  return resolveImageSrc(props.result.coverUrl)
})

const sourceLabels = computed(() => props.result.sources.map((source) => ({
  key: `${source.site}:${source.bookId}`,
  label: props.siteNames[source.site] || source.site,
})))

const visibleSources = computed(() => sourceLabels.value.slice(0, 4))
const hiddenSourceCount = computed(() => Math.max(0, sourceLabels.value.length - visibleSources.value.length))

watch(() => props.result.coverUrl, () => {
  coverFailed.value = false
})

function open() {
  emit('open', props.result)
}
</script>

<template>
  <article
    class="result-card card-pressable"
    tabindex="0"
    role="button"
    :aria-label="`打开小说 ${result.title || '未命名'}，${result.author || '未知作者'}，共 ${result.sourceCount} 个来源`"
    @click="open"
    @keydown.enter.prevent="open"
    @keydown.space.prevent="open"
  >
    <div class="result-cover">
      <img v-if="coverSrc" :src="coverSrc" :alt="`${result.title}封面`" loading="lazy" @error="coverFailed = true">
      <div v-else class="cover-fallback">
        <n-icon :size="26"><BookOutline /></n-icon>
        <span>文</span>
      </div>
      <span class="source-count">
        <n-icon :size="12"><LayersOutline /></n-icon>
        {{ result.sourceCount }} 源
      </span>
    </div>

    <div class="result-body">
      <header class="result-heading">
        <h2 class="result-title">{{ result.title || '未命名小说' }}</h2>
        <span v-if="result.status" class="status-chip" :class="{ 'status-chip--finished': normalizeNovelStatus(result.status) !== 'ongoing' }">{{ result.status }}</span>
        <span v-if="result.sourceCount > 1" class="multi-source">多源命中</span>
      </header>
      <div class="result-author">{{ result.author || '未知作者' }}</div>
      <p class="result-desc">{{ result.description || '这本书没有返回简介，点击卡片可以查看目录和详情。' }}</p>
      <footer class="result-footer">
        <div class="source-list">
          <span v-for="source in visibleSources" :key="source.key" class="source-chip">{{ source.label }}</span>
          <span v-if="hiddenSourceCount" class="source-chip source-more">+{{ hiddenSourceCount }}</span>
        </div>
        <span v-if="result.latestChapter" class="latest-chapter">{{ result.latestChapter }}</span>
      </footer>
    </div>
  </article>
</template>

<style scoped>
.result-card {
  position: relative;
  display: grid;
  grid-template-columns: clamp(78px, 9vw, 104px) minmax(0, 1fr);
  gap: 16px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, transform 0.15s, box-shadow 0.15s;
}

.result-card:hover,
.result-card:focus-visible {
  border-color: var(--accent);
  background: var(--bg-elevated);
  box-shadow: 0 8px 26px rgba(0, 0, 0, 0.18);
  transform: translateY(-2px);
  outline: none;
}

.result-card:focus-visible {
  box-shadow: 0 0 0 3px var(--accent-bg), 0 8px 26px rgba(0, 0, 0, 0.18);
}

.result-cover {
  position: relative;
  aspect-ratio: 3 / 4;
  overflow: hidden;
  border-radius: var(--radius-sm);
  background: var(--bg-hover);
}

.result-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cover-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  color: var(--text-muted);
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 700;
  background: linear-gradient(155deg, var(--bg-elevated), var(--bg-hover));
}

.source-count {
  position: absolute;
  right: 6px;
  bottom: 6px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 6px;
  border-radius: 999px;
  background: rgba(12, 14, 18, 0.82);
  color: var(--text-primary);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}

.result-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.result-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.result-title {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 750;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status-chip {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent);
  font-size: 11px;
  font-weight: 650;
  line-height: 1.5;
}

.status-chip--finished {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-secondary);
  font-weight: 500;
}

.multi-source {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent);
  font-size: 11px;
  font-weight: 650;
  line-height: 1.5;
}

.result-author {
  margin-top: 3px;
  color: var(--text-secondary);
  font-size: 13px;
}

.result-desc {
  display: -webkit-box;
  min-height: 42px;
  margin: 8px 0 12px;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.result-footer {
  display: flex;
  align-items: end;
  justify-content: space-between;
  gap: 12px;
  margin-top: auto;
}

.source-list {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  gap: 5px;
}

.source-chip {
  max-width: 130px;
  overflow: hidden;
  padding: 3px 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-more {
  flex-shrink: 0;
}

.latest-chapter {
  flex-shrink: 0;
  max-width: 34%;
  overflow: hidden;
  color: var(--text-muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 720px) {
  .result-card {
    grid-template-columns: 78px minmax(0, 1fr);
    gap: 12px;
    padding: 10px;
  }

  .result-desc {
    min-height: 0;
    -webkit-line-clamp: 2;
  }

  .result-footer {
    flex-direction: column;
    align-items: flex-start;
    gap: 7px;
  }

  .latest-chapter {
    max-width: 100%;
  }
}
</style>
