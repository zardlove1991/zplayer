<script setup lang="ts">
// 磁力搜索结果行卡（redesign，对齐 zplayer.pen「ZPlayer 磁力搜索 Redesign」帧）：
// BT 瓷贴/TMDB 海报 + 标题 + 元信息行（分类徽标·体积·做种/下载绿字）+ 右侧（时间/来源）+ 双操作钮。
// 做种数诚实展示：未知不臆造，0 做种弱化提示（源数据不一定准，不置灰下载按钮）。
import { computed } from 'vue'
import { CopyOutline, DownloadOutline, OpenOutline } from '@vicons/ionicons5'
import type { TorrentSearchResult } from '@zplayer/shared/torrent-search'
import type { TorrentMeta } from '@zplayer/shared/torrent-search'
import { getDesktopPlatform } from '@/platform/current'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

const props = defineProps<{
  result: TorrentSearchResult
  /** TMDB 元数据增强（海报/标题/评分/简介），由父层异步补齐；缺省 = 纯种子信息 */
  meta?: TorrentMeta
  /** 两跳懒解析进行中（父层抓详情页取磁力）：两个动作按钮进入「解析中…」禁用态 */
  resolving?: boolean
}>()

const emit = defineEmits<{
  (e: 'download', result: TorrentSearchResult): void
  (e: 'copy', result: TorrentSearchResult): void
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

/** 做种状态语义色：ok 绿 / zero 暖色警示 / unknown 中性灰（设计稿绿字 = ok 态） */
const seedStateClass = computed(() => {
  const s = props.result.seeders
  if (s == null) return 'seed--unknown'
  if (s === 0) return 'seed--zero'
  return 'seed--ok'
})
const seedLabel = computed(() => {
  const r = props.result
  if (r.seeders == null) return '做种未知'
  return r.leechers != null ? `${r.seeders} 做种 / ${r.leechers} 下载` : `${r.seeders} 做种`
})

async function copyText(text?: string) {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    showToast({ title: '已复制磁力链接' })
  }
  catch {
    // 剪贴板不可用：明确反馈失败，避免「点了没反应」被当成功能坏掉
    showToast({ title: '复制失败，请检查系统剪贴板权限' })
  }
}

/** 复制磁力：已有 magnetURI 直接复制；两跳行（downloadable 但无 magnetURI）交父层懒解析 */
async function onCopy() {
  if (props.result.magnetURI) {
    await copyText(props.result.magnetURI)
    return
  }
  emit('copy', props.result)
}

function openPage(url: string) {
  // 系统默认浏览器打开：Electron IPC，未注入时降级 window.open（同 PanGroupCard）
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
  <article class="mag-row" :class="{ 'mag-row--cold': result.seeders === 0 }">
    <!-- BT 瓷贴：TMDB 海报命中时换海报，缺省 BT mono 字贴 -->
    <div class="mag-tile" aria-hidden="true">
      <img
        v-if="meta?.state === 'ok' && meta.posterUrl"
        :src="meta.posterUrl"
        alt=""
        loading="lazy"
        @error="($event.target as HTMLImageElement).style.display = 'none'"
      >
      <span v-else-if="meta?.state === 'loading'" class="tile-skeleton" />
      <span v-else class="tile-fallback">BT</span>
    </div>

    <div class="mag-info">
      <h3 class="mag-title" :title="result.name">{{ result.name }}</h3>
      <div class="mag-meta">
        <span v-if="result.category" class="cat-badge">{{ result.category }}</span>
        <span v-if="sizeLabel" class="meta-size">{{ sizeLabel }}</span>
        <template v-if="sizeLabel">
          <span class="meta-dot">·</span>
        </template>
        <span
          class="meta-seed"
          :class="seedStateClass"
          :title="result.seeders === 0 ? '当前无做种，可能下载缓慢或失败' : undefined"
        >{{ seedLabel }}</span>
        <!-- TMDB 命中：中文标题·年份·评分 + 简介（种子 release 名是唯一可信信息，这两行解决"谁知道是啥"） -->
        <span v-if="metaLabel" class="meta-tmdb" :title="metaLabel">{{ metaLabel }}</span>
      </div>
      <p v-if="meta?.state === 'ok' && meta.overview" class="mag-overview" :title="meta.overview">{{ meta.overview }}</p>
    </div>

    <div class="mag-right">
      <time v-if="result.publishedAt" class="right-date">{{ result.publishedAt }}</time>
      <span class="right-source" :title="result.sourceName">{{ result.sourceName }}</span>
    </div>

    <div class="mag-actions">
      <button
        v-if="result.downloadable"
        class="act-dl"
        :disabled="resolving"
        title="加入磁力下载（后台下载，可在 设置 → 磁力下载 查看）"
        @click="emit('download', props.result)"
      >
        <svg class="act-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" y1="15" x2="12" y2="3" />
        </svg>
        {{ resolving ? '解析中…' : '添加下载' }}
      </button>
      <button v-else class="act-dl" disabled title="该结果没有可下载的磁力链接，可尝试打开详情页">添加下载</button>
      <button v-if="result.magnetURI || result.downloadable" class="act-copy" :disabled="resolving" title="复制磁力链接" @click="onCopy">
        <svg class="act-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect width="14" height="14" x="8" y="8" rx="2" />
          <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
        </svg>
        {{ resolving ? '解析中…' : '复制磁力' }}
      </button>
      <button v-if="result.pageUrl" class="act-copy" title="在浏览器打开详情页" @click="openPage(result.pageUrl)">
        <svg class="act-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M15 3h6v6" />
          <path d="M10 14 21 3" />
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
        </svg>
        详情页
      </button>
    </div>
  </article>
</template>

<style scoped>
.mag-row {
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 84px;
  padding: 12px 16px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
  transition: border-color var(--duration-fast) var(--ease-out);
}
.mag-row:hover { border-color: var(--border-hover); }

/* BT 瓷贴 */
.mag-tile {
  flex-shrink: 0;
  width: 44px;
  height: 44px;
  border-radius: 10px;
  background: var(--bg-elevated);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.mag-tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
.tile-fallback {
  font-family: var(--font-mono, monospace);
  font-size: 13px;
  font-weight: 700;
  color: var(--text-muted);
}
.tile-skeleton {
  width: 100%;
  height: 100%;
  background: linear-gradient(100deg, var(--bg-hover) 40%, color-mix(in oklab, var(--text-muted) 12%, transparent) 50%, var(--bg-hover) 60%);
  background-size: 200% 100%;
  animation: mag-tile-shimmer 1.2s ease infinite;
}
@keyframes mag-tile-shimmer {
  to { background-position: -200% 0; }
}

/* 主信息 */
.mag-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.mag-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mag-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 11px; }
.cat-badge {
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 10.5px;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-size { font-family: var(--font-mono, monospace); color: var(--text-muted); font-variant-numeric: tabular-nums; }
.meta-dot { color: var(--text-muted); opacity: 0.55; }
.meta-seed { font-family: var(--font-mono, monospace); font-variant-numeric: tabular-nums; }
.seed--ok { color: var(--success); }
.seed--zero { color: var(--warning); }
.seed--unknown { color: var(--text-muted); }
.meta-tmdb {
  color: var(--accent-text);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mag-overview {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
  display: -webkit-box;
  /* 简介只给一行提示，全文走 title tooltip（两行占卡片近半高度，行卡被简介撑高） */
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 右侧：时间 + 来源 */
.mag-right {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}
.right-date { font-family: var(--font-mono, monospace); font-size: 10.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.right-source {
  font-size: 10.5px;
  color: var(--text-muted);
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 双操作钮 */
.mag-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.act-dl {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 13px;
  border: none;
  border-radius: 9px;
  background: color-mix(in oklab, var(--accent) 15%, transparent);
  color: var(--accent-text);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
  transition: filter var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.act-dl:hover:not(:disabled) { filter: brightness(1.12); }
.act-dl:disabled { opacity: 0.5; cursor: not-allowed; }
.act-dl:focus-visible, .act-copy:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.act-copy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 13px;
  border: none;
  border-radius: 9px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.act-copy:hover { background: var(--bg-hover); color: var(--text-primary); }
.act-copy:disabled { opacity: 0.5; cursor: not-allowed; }
.act-icon { width: 13px; height: 13px; flex-shrink: 0; }

/* 0 做种的种子：整行轻微弱化但仍可操作 */
.mag-row--cold { background: color-mix(in oklab, var(--bg-surface) 92%, transparent); }
.mag-row--cold .mag-title { color: var(--text-secondary); }

@media (prefers-reduced-motion: reduce) {
  .mag-row, .act-dl, .act-copy { transition: none; }
  .tile-skeleton { animation-duration: 1.6s; }
}
</style>
