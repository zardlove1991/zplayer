<script setup lang="ts">
import { computed } from 'vue'
import { NButton, NIcon, NTag } from 'naive-ui'
import { CopyOutline, DownloadOutline, OpenOutline } from '@vicons/ionicons5'
import type { TorrentSearchResult } from '@zplayer/shared/torrent-search'
import type { TorrentMeta } from '@zplayer/shared/torrent-search'
import { getDesktopPlatform } from '@/platform/current'

const props = defineProps<{
  result: TorrentSearchResult
  /** TMDB 元数据增强（海报/标题/评分/简介），由父层异步补齐；缺省 = 纯种子信息 */
  meta?: TorrentMeta
}>()

const emit = defineEmits<{
  (e: 'download', result: TorrentSearchResult): void
}>()

function fmtBytes(n?: number): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, '')} ${units[i]}`
}

const sizeLabel = computed(() => fmtBytes(props.result.size))

/** TMDB 命中后：TMDB 标题（中文）与种子 release 名不一致时展示，帮用户确认是同一部片 */
const metaLabel = computed(() => {
  const m = props.meta
  if (m?.state !== 'ok') return ''
  const bits: string[] = []
  if (m.title) bits.push(m.title)
  if (m.year) bits.push(m.year)
  if (m.voteAverage) bits.push(`★ ${m.voteAverage.toFixed(1)}`)
  return bits.join(' · ')
})

/** 做种数诚实展示：未知不臆造，0 做种弱化提示（源数据不一定准，不置灰下载按钮） */
const seedLabel = computed(() => {
  const r = props.result
  if (r.seeders == null) return '做种未知'
  return r.leechers != null ? `${r.seeders} 做种 / ${r.leechers} 下载` : `${r.seeders} 做种`
})
const seedStateClass = computed(() => {
  const s = props.result.seeders
  if (s == null) return 'meta-seed--unknown'
  if (s === 0) return 'meta-seed--zero'
  return 'meta-seed--ok'
})

async function copyText(text?: string) {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
  }
  catch {
    // 剪贴板不可用时静默（Electron 渲染层通常可用）
  }
}

function openPage(url: string) {
  // 系统默认浏览器打开：Electron IPC，未注入时降级 window.open（同 PanResultCard）
  const invoked = getDesktopPlatform().capabilities.legacyServices
    ? getDesktopPlatform().legacy.invoke('zplayer:open-external', url)
    : undefined
  Promise.resolve(invoked)
    .then((handled: unknown) => {
      if (!handled) window.open(url, '_blank', 'noopener')
    })
    .catch(() => window.open(url, '_blank', 'noopener'))
}
</script>

<template>
  <article class="magnet-card" :class="{ 'magnet-card--cold': result.seeders === 0 }">
    <div class="magnet-card__body">
      <div class="magnet-card__poster" aria-hidden="true">
        <img
          v-if="meta?.state === 'ok' && meta.posterUrl"
          :src="meta.posterUrl"
          alt=""
          width="44"
          height="66"
          loading="lazy"
          @error="($event.target as HTMLImageElement).style.display = 'none'"
        >
        <span v-else-if="meta?.state === 'loading'" class="poster-skeleton" />
        <span v-else class="poster-fallback">BT</span>
      </div>

      <div class="magnet-card__main">
        <header class="magnet-card__head">
          <h3 class="magnet-card__title" :title="result.name">{{ result.name }}</h3>
          <time v-if="result.publishedAt" class="magnet-card__time">{{ result.publishedAt }}</time>
        </header>

        <div class="magnet-card__meta">
          <n-tag v-if="result.category" size="tiny" round :bordered="false" class="meta-cat">{{ result.category }}</n-tag>
          <span v-if="sizeLabel" class="meta-item">{{ sizeLabel }}</span>
          <span class="meta-item meta-seed" :class="seedStateClass" :title="result.seeders === 0 ? '当前无做种，可能下载缓慢或失败' : undefined">
            {{ seedLabel }}
          </span>
          <span class="meta-item meta-source" :title="result.sourceName">{{ result.sourceName }}</span>
        </div>

        <!-- TMDB 命中：中文标题·年份·评分 + 简介（种子 release 名是唯一可信信息，这两行解决"谁知道是啥"） -->
        <p v-if="metaLabel" class="magnet-card__tmdb">{{ metaLabel }}</p>
        <p v-if="meta?.state === 'ok' && meta.overview" class="magnet-card__overview" :title="meta.overview">{{ meta.overview }}</p>

        <div class="magnet-card__actions">
          <n-button
            v-if="result.downloadable"
            size="tiny" type="primary" secondary
            title="加入磁力下载（后台下载，可在 设置 → 磁力下载 查看）"
            @click="emit('download', props.result)"
          >
            <template #icon><n-icon aria-hidden="true"><DownloadOutline /></n-icon></template>
            添加下载
          </n-button>
          <n-button v-else size="tiny" disabled title="该结果没有可下载的磁力链接，可尝试打开详情页">
            添加下载
          </n-button>
          <n-button v-if="result.magnetURI" size="tiny" quaternary title="复制磁力链接" @click="copyText(result.magnetURI)">
            <template #icon><n-icon aria-hidden="true"><CopyOutline /></n-icon></template>
            复制磁力
          </n-button>
          <n-button v-if="result.pageUrl" size="tiny" quaternary title="在浏览器打开详情页" @click="openPage(result.pageUrl)">
            <template #icon><n-icon aria-hidden="true"><OpenOutline /></n-icon></template>
            详情页
          </n-button>
        </div>
      </div>
    </div>
  </article>
</template>

<style scoped>
.magnet-card {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 14px 16px;
  background: var(--bg-elevated);
  transition: border-color 0.15s ease;
}
.magnet-card:hover { border-color: var(--border-hover); }

/* 海报缩略 + 主信息两栏布局 */
.magnet-card__body {
  display: flex;
  gap: 12px;
  min-width: 0;
}
.magnet-card__poster {
  flex-shrink: 0;
  width: 44px;
  height: 66px;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--bg-hover);
  display: flex;
  align-items: center;
  justify-content: center;
}
.magnet-card__poster img {
  width: 44px;
  height: 66px;
  object-fit: cover;
  display: block;
}
.poster-fallback {
  font-size: 10px;
  font-weight: 700;
  color: var(--text-muted);
  letter-spacing: 0.05em;
}
.poster-skeleton {
  width: 44px;
  height: 66px;
  background: linear-gradient(100deg, var(--bg-hover) 40%, color-mix(in oklab, var(--text-muted) 12%, transparent) 50%, var(--bg-hover) 60%);
  background-size: 200% 100%;
  animation: magnet-poster-shimmer 1.2s ease infinite;
}
@keyframes magnet-poster-shimmer {
  to { background-position: -200% 0; }
}
.magnet-card__main {
  flex: 1;
  min-width: 0;
}

.magnet-card__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.magnet-card__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.magnet-card__time {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.magnet-card__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}
.meta-cat {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.meta-item { white-space: nowrap; }
/* 做种状态语义色：ok 绿 / zero 暖色警示 / unknown 中性灰 */
.meta-seed {
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  font-variant-numeric: tabular-nums;
}
.meta-seed--ok { color: var(--success); background: color-mix(in oklab, var(--success) 12%, transparent); }
.meta-seed--zero { color: var(--warning); background: color-mix(in oklab, var(--warning) 14%, transparent); }
.meta-seed--unknown { color: var(--text-muted); background: var(--bg-hover); font-weight: 400; }
.meta-source {
  margin-left: auto;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text-muted);
}

.magnet-card__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
}

/* TMDB 元数据行 */
.magnet-card__tmdb {
  margin: 8px 0 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.magnet-card__overview {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 0 做种的种子：整卡轻微弱化但仍可操作 */
.magnet-card--cold { background: color-mix(in oklab, var(--bg-elevated) 92%, transparent); }
.magnet-card--cold .magnet-card__title { color: var(--text-secondary); }
</style>
