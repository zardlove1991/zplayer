<script setup lang="ts">
import { computed, onUnmounted, shallowRef } from 'vue'
import { formatHotValue } from '@zplayer/shared/news'
import type { NewsItem } from '@zplayer/shared/news'

// 列表行：daily（60s 日报，纯文本不可点击 + 复制）与 rank（热度排行，可点击外链）双形态。
// 签名元素「热度条」：宽度 = hotValue / 本榜最大值（maxHotValue 由父级按列表算好传入），
// 只在存在数值热度时渲染；知乎仅有 hotLabel 展示串 → 只显示文字不画条（不臆造比例）。
// 主点击走父级按偏好的阅读方式（open 事件）；↗ 按钮始终系统浏览器（external 事件）。
const props = defineProps<{
  item: NewsItem
  /** 排行序号（1 起）；daily 形态也用它做编号 */
  rank: number
  variant: 'daily' | 'rank'
  /** 本榜最大 hotValue（热度条等比基准）；无数值热度的榜单不传 */
  maxHotValue?: number
}>()

defineEmits<{
  (e: 'open', item: NewsItem): void
  (e: 'external', item: NewsItem): void
}>()

const copied = shallowRef(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null
onUnmounted(() => {
  if (copyTimer) clearTimeout(copyTimer)
})

const hotText = computed(() => {
  if (props.item.hotValue != null) return formatHotValue(props.item.hotValue)
  return props.item.hotLabel
})

const barRatio = computed(() => {
  const v = props.item.hotValue
  if (v == null || !props.maxHotValue || props.maxHotValue <= 0) return undefined
  return Math.min(Math.max(v / props.maxHotValue, 0.03), 1)
})

const topRank = computed(() => props.rank <= 3 && props.variant === 'rank')

async function copyTitle() {
  try {
    await navigator.clipboard.writeText(props.item.title)
    copied.value = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { copied.value = false }, 1200)
  }
  catch {
    // 剪贴板不可用时静默（Electron 渲染层通常可用）
  }
}
</script>

<template>
  <!-- 60s 日报行：纯文本，不可点击，hover 复制 -->
  <div v-if="variant === 'daily'" class="news-row news-row--daily">
    <span class="news-row__rank" aria-hidden="true">{{ String(rank).padStart(2, '0') }}</span>
    <span class="news-row__title" :title="item.title">{{ item.title }}</span>
    <button
      type="button"
      class="news-row__copy"
      :title="copied ? '已复制' : '复制文本'"
      @click="copyTitle"
    >
      {{ copied ? '已复制' : '复制' }}
    </button>
  </div>

  <!-- 排行行：序号 + 主链接（标题+热度条）+ 热度文本 + ↗ 外部按钮 -->
  <div v-else class="news-row news-row--rank" :class="{ 'news-row--static': !item.url }">
    <span class="news-row__rank" :class="{ 'news-row__rank--top': topRank }" aria-hidden="true">
      {{ String(rank).padStart(2, '0') }}
    </span>
    <a
      v-if="item.url"
      class="news-row__main news-row__link"
      :href="item.url"
      :title="item.title"
      @click.prevent="$emit('open', item)"
    >
      <span class="news-row__title">{{ item.title }}</span>
      <span v-if="barRatio != null" class="news-row__bar" aria-hidden="true">
        <span class="news-row__bar-fill" :style="{ width: `${barRatio * 100}%` }" />
      </span>
    </a>
    <span v-else class="news-row__main">
      <span class="news-row__title">{{ item.title }}</span>
    </span>
    <span v-if="hotText" class="news-row__hot">{{ hotText }}</span>
    <button
      v-if="item.url"
      type="button"
      class="news-row__ext"
      title="在系统浏览器打开"
      aria-label="在系统浏览器打开"
      @click="$emit('external', item)"
    >↗</button>
  </div>
</template>

<style scoped>
.news-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  min-width: 0;
}

.news-row--rank {
  color: inherit;
  transition: background 0.15s ease;
}
.news-row--rank:hover { background: var(--bg-hover); }
.news-row--rank:focus-within { outline: 2px solid var(--accent); outline-offset: -1px; }
.news-row--static { cursor: default; }

.news-row--daily {
  padding: 8px 10px;
}
.news-row--daily:hover { background: var(--bg-hover); }

.news-row__rank {
  flex-shrink: 0;
  width: 26px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
  text-align: right;
}
.news-row__rank--top {
  color: var(--accent);
  font-weight: 700;
}

.news-row__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.news-row__link {
  text-decoration: none;
  color: inherit;
  cursor: pointer;
}
.news-row__link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 2px; }

.news-row__title {
  font-size: 13.5px;
  line-height: 1.45;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.news-row__bar {
  height: 3px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--border) 70%, transparent);
  overflow: hidden;
}
.news-row__bar-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, color-mix(in oklab, var(--accent) 55%, transparent), var(--accent));
}

.news-row__hot {
  flex-shrink: 0;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}

.news-row__ext {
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
  opacity: 0;
  transition: opacity 0.12s ease, color 0.15s ease, background 0.15s ease;
}
.news-row--rank:hover .news-row__ext,
.news-row__ext:focus-visible { opacity: 1; }
.news-row__ext:hover { color: var(--accent); background: var(--accent-bg); }
.news-row__ext:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.news-row__copy {
  flex-shrink: 0;
  background: none;
  border: none;
  cursor: pointer;
  font-size: 11px;
  font-family: inherit;
  color: var(--text-muted);
  padding: 2px 6px;
  border-radius: 4px;
  opacity: 0;
  transition: opacity 0.12s ease, color 0.15s ease, background 0.15s ease;
}
.news-row--daily:hover .news-row__copy,
.news-row__copy:focus-visible { opacity: 1; }
.news-row__copy:hover { color: var(--accent); background: var(--accent-bg); }
.news-row__copy:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

@media (prefers-reduced-motion: reduce) {
  .news-row--rank, .news-row__copy, .news-row__ext { transition: none; }
}
</style>
