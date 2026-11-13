<script setup lang="ts">
// 网盘搜索结果分组卡（redesign，对齐 zplayer.pen「ZPlayer 网盘搜索」帧）：
// 按盘类型分组的行卡——组头（类型图标+条数+有效性小结）+ 链接行（盘类型 chip +
// 关键词高亮标题 + 元信息行 + 状态胶囊 + 行内操作）。有效性判定来自 checkedStates。
import { computed } from 'vue'
import { NIcon } from 'naive-ui'
import {
  CheckmarkCircleOutline, CloudOutline, CopyOutline, DownloadOutline, OpenOutline,
  ShieldCheckmarkOutline,
} from '@vicons/ionicons5'
import { PAN_LINK_STATE_LABELS } from '@zplayer/shared/pan'
import type { PanLink, PanLinkState, PanSearchItem } from '@zplayer/shared/pan'
import { getDesktopPlatform } from '@/platform/current'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

/** 一行 = 一条链接（带所属消息标题），由页面按盘类型分组后传入（结构化类型，页面本地同形） */
interface PanGroupRow {
  item: PanSearchItem
  link: PanLink
}

const props = defineProps<{
  /** 盘类型键（baidu/quark/…/others，unknown 原样展示大写） */
  type: string
  rows: PanGroupRow[]
  checkedStates: Record<string, PanLinkState>
  checkingKeys: Set<string>
  /** 关键词命中高亮（无则整行主色） */
  keyword: string
}>()

const emit = defineEmits<{
  (e: 'check', link: PanLink): void
  (e: 'download', link: PanLink): void
}>()

/** 盘类型固定色相（低饱和 tint 底 + 同系前景，未知类型中性色） */
const DRIVE_TINT: Record<string, string> = {
  baidu: '#5B8CFF',
  quark: '#3AA0FF',
  aliyun: '#FF8A3D',
  uc: '#F5B94D',
  '115': '#F5B94D',
  '123': '#F5B94D',
  tianyi: '#E05A9B',
  mobile: '#4CB8A4',
  pikpak: '#8B7CF6',
  xunlei: '#4CB8E0',
  magnetic: '#C084FC',
  ed2k: '#C084FC',
  others: '#9AA3B5',
}
const tint = computed(() => DRIVE_TINT[props.type] ?? DRIVE_TINT.others!)

const label = computed(() => {
  // PAN_CLOUD_TYPE_LABELS 未收录的未知类型原样大写（与旧结果卡徽标口径一致）
  const known: Record<string, string> = {
    baidu: '百度网盘', quark: '夸克网盘', aliyun: '阿里云盘', uc: 'UC 网盘',
    '115': '115 网盘', '123': '123 网盘', tianyi: '天翼云盘', mobile: '移动云盘',
    pikpak: 'PikPak', xunlei: '迅雷网盘', magnetic: '磁力链接', ed2k: '电驴链接', others: '其他',
  }
  return known[props.type] ?? props.type.toUpperCase()
})

/** 有效性小结：有判定结论的链接里 ok 占比（检测中/未测不算） */
const checkedRows = computed(() => props.rows.filter(r => props.checkedStates[panKey(r.link)] !== undefined))
const okCount = computed(() => checkedRows.value.filter(r => props.checkedStates[panKey(r.link)] === 'ok').length)

function panKey(link: Pick<PanLink, 'url' | 'diskType'>): string {
  return `${link.diskType ?? 'others'}|${link.url}`
}

function stateOf(link: PanLink): PanLinkState | undefined {
  return props.checkedStates[panKey(link)]
}
const stateLabel = (link: PanLink): string => {
  const state = stateOf(link)
  return state ? PAN_LINK_STATE_LABELS[state] : ''
}
const isChecking = (link: PanLink): boolean => props.checkingKeys.has(panKey(link))

function isTorrent(link: PanLink): boolean {
  // 仅磁力可进下载链路：主进程 parseMagnetUri 只认 magnet:? 前缀，ed2k 传进去必然报错
  return link.diskType === 'magnetic' || /^magnet:/i.test(link.url)
}
const isOpenable = (link: PanLink): boolean => /^https?:\/\//i.test(link.url)

function hostOf(link: PanLink): string {
  try {
    return new URL(link.url).hostname
  }
  catch {
    return link.url.length > 48 ? `${link.url.slice(0, 48)}…` : link.url
  }
}

/** 关键词命中拆分（大小写不敏感，命中段高亮；无命中返回 null 整段主色） */
const splitTitle = (title: string): { pre: string, hit: string, rest: string } | null => {
  const kw = props.keyword.trim()
  if (!kw) return null
  const idx = title.toLowerCase().indexOf(kw.toLowerCase())
  if (idx < 0) return null
  return { pre: title.slice(0, idx), hit: title.slice(idx, idx + kw.length), rest: title.slice(idx + kw.length) }
}

async function copyLink(link: PanLink) {
  const text = link.password ? `${link.url} 提取码：${link.password}` : link.url
  try {
    await navigator.clipboard.writeText(text)
    showToast({ title: '已复制链接' + (link.password ? '（含提取码）' : '') })
  }
  catch {
    // 剪贴板不可用：明确反馈失败，避免「点了没反应」被当成功能坏掉
    showToast({ title: '复制失败，请检查系统剪贴板权限' })
  }
}

function openLink(link: PanLink) {
  // 系统默认浏览器打开：Electron IPC，未注入时降级 window.open
  const invoked = getDesktopPlatform().capabilities.legacyServices
    ? getDesktopPlatform().legacy.invoke('zplayer:open-external', link.url)
    : undefined
  Promise.resolve(invoked)
    .then((handled: unknown) => {
      if (!handled) window.open(link.url, '_blank', 'noopener')
    })
    .catch(() => window.open(link.url, '_blank', 'noopener'))
}
</script>

<template>
  <section class="pan-group">
    <header class="group-head">
      <span class="group-icon" :style="{ color: tint, background: `color-mix(in oklab, ${tint} 12%, transparent)` }">
        <NIcon :component="CloudOutline" :size="15" />
      </span>
      <span class="group-title">{{ label }}</span>
      <span class="group-count">{{ rows.length }} 条</span>
      <span class="flex-spacer" />
      <span
        v-if="checkedRows.length"
        class="group-health"
        :class="{ all: okCount === checkedRows.length }"
        :title="`已检测 ${checkedRows.length} 条，${okCount} 条有效`"
      >
        <NIcon :component="CheckmarkCircleOutline" :size="12" />
        {{ okCount }}/{{ checkedRows.length }} 有效
      </span>
    </header>

    <div class="group-rows">
      <div v-for="(row, i) in rows" :key="panKey(row.link) + i" class="pan-row">
        <span class="drive-chip" :style="{ color: tint, background: `color-mix(in oklab, ${tint} 12%, transparent)` }">
          <NIcon :component="CloudOutline" :size="16" />
        </span>

        <div class="row-text">
          <div class="row-name" :title="row.item.title">
            <template v-if="splitTitle(row.item.title)">
              <span class="name-hit">{{ splitTitle(row.item.title)!.pre }}</span><span class="name-hit kw">{{ splitTitle(row.item.title)!.hit }}</span><span class="name-hit">{{ splitTitle(row.item.title)!.rest }}</span>
            </template>
            <template v-else>{{ row.item.title }}</template>
          </div>
          <div class="row-meta">
            <span v-if="row.link.workTitle" class="meta-item">{{ row.link.workTitle }}</span>
            <span class="meta-dot" v-if="row.link.workTitle">·</span>
            <span class="meta-domain">{{ hostOf(row.link) }}</span>
            <template v-if="row.link.password">
              <span class="meta-dot">·</span>
              <span class="meta-item">提取码 {{ row.link.password }}</span>
            </template>
            <template v-if="row.link.datetime || row.item.datetime">
              <span class="meta-dot">·</span>
              <span class="meta-date">{{ row.link.datetime || row.item.datetime }}</span>
            </template>
          </div>
        </div>

        <span v-if="isChecking(row.link)" class="state-pill is-checking">
          <span class="pill-dot" />
          检测中
        </span>
        <span v-else-if="stateOf(row.link)" class="state-pill" :class="`is-${stateOf(row.link)}`">
          <span class="pill-dot" />
          {{ stateLabel(row.link) }}
        </span>

        <div class="row-actions">
          <button class="row-btn" title="复制链接（含提取码）" @click="copyLink(row.link)">
            <NIcon :component="CopyOutline" :size="15" />
          </button>
          <button v-if="isOpenable(row.link)" class="row-btn" title="在浏览器打开" @click="openLink(row.link)">
            <NIcon :component="OpenOutline" :size="15" />
          </button>
          <button
            v-else-if="isTorrent(row.link)"
            class="row-btn"
            title="添加到磁力下载"
            @click="emit('download', row.link)"
          >
            <NIcon :component="DownloadOutline" :size="15" />
          </button>
          <button
            v-if="isOpenable(row.link)"
            class="row-btn"
            title="检测链接有效性"
            :disabled="isChecking(row.link)"
            @click="emit('check', row.link)"
          >
            <NIcon :component="ShieldCheckmarkOutline" :size="15" />
            <span v-if="isChecking(row.link)" class="row-btn__spinner" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.pan-group {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
  padding: 14px 8px;
}

/* 组头 */
.group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  min-height: 24px;
}
.group-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  flex-shrink: 0;
}
.group-title { font-size: 13.5px; font-weight: 600; color: var(--text-primary); }
.group-count { font-size: 11.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.flex-spacer { flex: 1; }
.group-health {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--warning);
  font-variant-numeric: tabular-nums;
}
.group-health.all { color: var(--success); }

/* 链接行 */
.group-rows { display: flex; flex-direction: column; padding-top: 6px; }
.pan-row {
  display: flex;
  align-items: center;
  gap: 11px;
  min-height: 66px;
  padding: 8px 10px;
  border-radius: 8px;
  transition: background var(--duration-fast) var(--ease-out);
}
.pan-row + .pan-row { border-top: 1px solid var(--border-faint, color-mix(in oklab, var(--border) 55%, transparent)); }
.pan-row:hover { background: var(--bg-elevated); }

.drive-chip {
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  flex-shrink: 0;
}

.row-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.row-name {
  font-size: 13.5px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.name-hit.kw { color: var(--accent-text); font-weight: 600; }

.row-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  white-space: nowrap;
}
.meta-domain { font-family: var(--font-mono, monospace); color: var(--text-muted); }
.meta-item { color: var(--text-secondary); flex-shrink: 0; }
.meta-date { color: var(--text-muted); flex-shrink: 0; font-variant-numeric: tabular-nums; }
.meta-dot { color: var(--text-muted); opacity: 0.55; flex-shrink: 0; }

/* 状态胶囊（有效/检测中/失效/已封禁/不支持/不确定） */
.state-pill {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 10.5px;
}
.pill-dot { width: 5px; height: 5px; border-radius: 999px; background: currentcolor; }
.state-pill.is-ok { color: var(--success); background: color-mix(in oklab, var(--success) 10%, transparent); }
.state-pill.is-checking, .state-pill.is-locked { color: var(--warning); background: color-mix(in oklab, var(--warning) 10%, transparent); }
.state-pill.is-bad { color: var(--danger); background: color-mix(in oklab, var(--danger) 10%, transparent); }
.state-pill.is-uncertain, .state-pill.is-unsupported { color: var(--text-muted); background: var(--bg-elevated); }

/* 行内操作 */
.row-actions { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }
.row-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out), transform 0.12s ease;
}
.row-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.row-btn:active:not(:disabled) { transform: scale(0.94); }
.row-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.row-btn:disabled { opacity: 0.5; cursor: wait; }

/* 检测进行中的微型 spinner（transform/opacity 动画，GPU 友好） */
.row-btn__spinner {
  position: absolute;
  inset: 0;
  margin: auto;
  width: 12px;
  height: 12px;
  border: 2px solid color-mix(in oklab, var(--accent) 35%, transparent);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: pan-spin 0.7s linear infinite;
}
@keyframes pan-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .row-btn { transition: none; }
  .row-btn__spinner { animation-duration: 1.6s; }
}
</style>
