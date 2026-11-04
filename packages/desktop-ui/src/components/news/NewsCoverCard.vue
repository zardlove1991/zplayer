<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { formatHotValue } from '@zplayer/shared/news'
import type { NewsItem } from '@zplayer/shared/news'

// 图文卡：抖音/头条热点与 RSS 订阅（带封面）的条目形态。
// cover 是平台签名 URL（有时效），过期 404 → onerror 隐藏降级纯文本行，不重试。
// 主点击（封面+标题+摘要区域）走父级按偏好的阅读方式（open 事件）；
// meta 行的 ↗ 按钮始终系统浏览器（external 事件）。
const props = defineProps<{
  item: NewsItem
}>()

defineEmits<{
  (e: 'open', item: NewsItem): void
  (e: 'external', item: NewsItem): void
}>()

const coverBroken = shallowRef(false)
// 条目引用变化（feed 刷新后同 key 复用组件）时重置封面状态
watch(() => props.item.cover, () => { coverBroken.value = false })

const showCover = computed(() => Boolean(props.item.cover) && !coverBroken.value)
const hotText = computed(() => {
  if (props.item.hotValue != null) return formatHotValue(props.item.hotValue)
  return props.item.hotLabel
})
</script>

<template>
  <!-- 有链接：主点击区（封面+标题+摘要）走偏好路由，meta 行 ↗ 始终外部 -->
  <div class="news-card" :class="{ 'news-card--plain': !showCover, 'news-card--static': !item.url }">
    <a
      v-if="item.url"
      class="news-card__link"
      :href="item.url"
      :title="item.title"
      @click.prevent="$emit('open', item)"
    >
      <img
        v-if="showCover"
        class="news-card__cover"
        :src="item.cover"
        alt=""
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        @error="coverBroken = true"
      >
      <div class="news-card__body">
        <h3 class="news-card__title">{{ item.title }}</h3>
        <p v-if="item.summary" class="news-card__summary">{{ item.summary }}</p>
      </div>
    </a>
    <div v-else class="news-card__link news-card__link--static">
      <img
        v-if="showCover"
        class="news-card__cover"
        :src="item.cover"
        alt=""
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        @error="coverBroken = true"
      >
      <div class="news-card__body">
        <h3 class="news-card__title">{{ item.title }}</h3>
        <p v-if="item.summary" class="news-card__summary">{{ item.summary }}</p>
      </div>
    </div>
    <div class="news-card__meta">
      <span class="news-card__source">{{ item.sourceName }}</span>
      <span v-if="hotText" class="news-card__hot">{{ hotText }}</span>
      <time v-if="item.publishedAt" class="news-card__time">{{ item.publishedAt }}</time>
      <button
        v-if="item.url"
        type="button"
        class="news-card__ext"
        title="在系统浏览器打开"
        aria-label="在系统浏览器打开"
        @click="$emit('external', item)"
      >↗</button>
    </div>
  </div>
</template>

<style scoped>
.news-card {
  display: flex;
  flex-direction: column;
  height: 100%;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 12px;
  background: var(--bg-elevated);
  transition: border-color 0.15s ease;
  min-width: 0;
}
.news-card:hover { border-color: var(--border-hover); }
.news-card:focus-within { outline: 2px solid var(--accent); outline-offset: 1px; }

.news-card__link {
  display: flex;
  gap: 12px;
  flex: 1;
  min-height: 0;
  text-decoration: none;
  color: inherit;
  cursor: pointer;
  min-width: 0;
}
/* 无合法链接的静态降级卡：不可点击、不进聚焦环 */
.news-card__link--static { cursor: default; }
.news-card--static { cursor: default; }
.news-card--static:hover { border-color: var(--border); }
.news-card__link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--radius-sm); }

.news-card__cover {
  width: 108px;
  height: 76px;
  flex-shrink: 0;
  object-fit: cover;
  border-radius: var(--radius-sm);
  background: var(--bg-hover);
}

.news-card__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.news-card__title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.news-card__summary {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.news-card__meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 9px;
  font-size: 11px;
  color: var(--text-muted);
  min-width: 0;
}
.news-card__source {
  flex-shrink: 0;
  color: var(--accent);
  background: var(--accent-bg);
  padding: 1px 6px;
  border-radius: 4px;
}
.news-card__hot { flex-shrink: 0; font-variant-numeric: tabular-nums; }
.news-card__time {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.news-card__ext {
  flex-shrink: 0;
  background: none;
  border: none;
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
  font-family: inherit;
  color: var(--text-muted);
  padding: 3px 5px;
  border-radius: 4px;
  opacity: 0.55;
  transition: opacity 0.12s ease, color 0.15s ease, background 0.15s ease;
}
.news-card:hover .news-card__ext { opacity: 1; }
.news-card__ext:hover { color: var(--accent); background: var(--accent-bg); }
.news-card__ext:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; opacity: 1; }

@media (prefers-reduced-motion: reduce) {
  .news-card, .news-card__ext { transition: none; }
}
</style>
