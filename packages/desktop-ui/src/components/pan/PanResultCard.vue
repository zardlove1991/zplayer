<script setup lang="ts">
import { computed } from 'vue'
import { NIcon, NTag } from 'naive-ui'
import { CopyOutline, OpenOutline, DownloadOutline, ShieldCheckmarkOutline } from '@vicons/ionicons5'
import { PAN_CLOUD_TYPE_LABELS, PAN_LINK_STATE_LABELS } from '@zplayer/shared/pan'
import type { PanLink, PanLinkState, PanSearchItem } from '@zplayer/shared/pan'
import { getDesktopPlatform } from '@/platform/current'

const props = defineProps<{
  item: PanSearchItem
  checkedStates: Record<string, PanLinkState>
  checkingKeys: Set<string>
}>()

const emit = defineEmits<{
  (e: 'check', link: PanLink): void
  (e: 'download', link: PanLink): void
}>()

function panLinkKey(link: Pick<PanLink, 'url' | 'diskType'>): string {
  return `${link.diskType ?? 'others'}|${link.url}`
}

function typeLabel(link: PanLink): string {
  if (!link.diskType) return '未知'
  return PAN_CLOUD_TYPE_LABELS[link.diskType] ?? link.diskType.toUpperCase()
}

function isTorrent(link: PanLink): boolean {
  // 仅磁力可进下载链路：主进程 parseMagnetUri 只认 magnet:? 前缀，ed2k 传进去必然报错
  return link.diskType === 'magnetic' || /^magnet:/i.test(link.url)
}

function isOpenable(link: PanLink): boolean {
  return /^https?:\/\//i.test(link.url)
}

function hostOf(link: PanLink): string {
  try {
    return new URL(link.url).hostname
  }
  catch {
    return link.url.length > 48 ? `${link.url.slice(0, 48)}…` : link.url
  }
}

const stateOf = (link: PanLink): PanLinkState | undefined => props.checkedStates[panLinkKey(link)]
const stateLabel = (link: PanLink): string => {
  const state = stateOf(link)
  return state ? PAN_LINK_STATE_LABELS[state] : ''
}
const isChecking = (link: PanLink): boolean => props.checkingKeys.has(panLinkKey(link))

/** 勾选码/磁力等 URL 之外的补充信息行（note 优先，其余复用 content 摘要） */
const metaNote = computed(() => props.item.content?.trim() || '')

async function copyLink(link: PanLink) {
  const text = link.password ? `${link.url} 提取码：${link.password}` : link.url
  try {
    await navigator.clipboard.writeText(text)
  }
  catch {
    // 剪贴板不可用时静默（Electron 渲染层通常可用）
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
  <article class="pan-card">
    <header class="pan-card__head">
      <h3 class="pan-card__title" :title="item.title">{{ item.title }}</h3>
      <time v-if="item.datetime" class="pan-card__time">{{ item.datetime }}</time>
    </header>

    <div v-if="item.channel || item.tags?.length" class="pan-card__tags">
      <n-tag v-if="item.channel" size="tiny" round :bordered="false" class="tag-channel">{{ item.channel }}</n-tag>
      <n-tag v-for="tag in item.tags" :key="tag" size="tiny" round :bordered="false">{{ tag }}</n-tag>
    </div>

    <p v-if="metaNote" class="pan-card__note">{{ metaNote }}</p>

    <ul class="pan-card__links">
      <li v-for="(link, i) in item.links" :key="panLinkKey(link) + i" class="pan-link-row">
        <span class="link-badge" :class="`link-badge--${link.diskType ?? 'others'}`">{{ typeLabel(link) }}</span>

        <span class="link-host" :title="link.url">
          <span v-if="link.workTitle" class="link-work">{{ link.workTitle }}</span>
          {{ hostOf(link) }}
        </span>
        <span v-if="link.password" class="link-pwd">提取码 {{ link.password }}</span>

        <span v-if="stateOf(link)" class="link-state" :class="`link-state--${stateOf(link)}`">
          {{ stateLabel(link) }}
        </span>

        <div class="link-actions">
          <button class="link-btn" title="复制链接（含提取码）" @click="copyLink(link)">
            <n-icon size="14"><CopyOutline /></n-icon>
          </button>
          <button v-if="isOpenable(link)" class="link-btn" title="在浏览器打开" @click="openLink(link)">
            <n-icon size="14"><OpenOutline /></n-icon>
          </button>
          <button
            v-else-if="isTorrent(link)"
            class="link-btn"
            title="添加到磁力下载"
            @click="emit('download', link)"
          >
            <n-icon size="14"><DownloadOutline /></n-icon>
          </button>
          <button
            v-if="isOpenable(link)"
            class="link-btn link-btn--check"
            title="检测链接有效性"
            :disabled="isChecking(link)"
            @click="emit('check', link)"
          >
            <n-icon size="14"><ShieldCheckmarkOutline /></n-icon>
            <span v-if="isChecking(link)" class="link-btn__spinner" aria-hidden="true" />
          </button>
        </div>
      </li>
    </ul>

    <p v-if="!item.links.length" class="pan-card__no-link">未解析到可用链接</p>
  </article>
</template>

<style scoped>
.pan-card {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 14px 16px;
  background: var(--bg-elevated);
  transition: border-color 0.15s ease;
}
.pan-card:hover { border-color: var(--border-hover); }

.pan-card__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.pan-card__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.pan-card__time {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.pan-card__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.tag-channel { max-width: 160px; overflow: hidden; text-overflow: ellipsis; }

.pan-card__note {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.pan-card__links {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  border-top: 1px solid var(--border);
}
.pan-link-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}
.pan-link-row:last-child { border-bottom: none; }

/* 盘类型徽标：按类型固定色相（低饱和底 + 同系前景），未知类型中性色 */
.link-badge {
  flex-shrink: 0;
  min-width: 58px;
  text-align: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--bg-hover);
  color: var(--text-secondary);
}
.link-badge--quark { background: color-mix(in oklab, #4f7cf7 16%, transparent); color: #7ba0f9; }
.link-badge--baidu { background: color-mix(in oklab, #2932e1 14%, transparent); color: #7d84f0; }
.link-badge--aliyun { background: color-mix(in oklab, #ff6a00 16%, transparent); color: #ff9a52; }
.link-badge--uc, .link-badge--115, .link-badge--123 { background: color-mix(in oklab, #f59e0b 16%, transparent); color: #fbbf4c; }
.link-badge--magnetic, .link-badge--ed2k { background: color-mix(in oklab, #a855f7 14%, transparent); color: #c084fc; }

.link-host {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);
  font-family: var(--font-mono, monospace);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 同一消息含多个作品的链接时，前置作品名区分 */
.link-work {
  color: var(--accent);
  font-family: inherit;
  margin-right: 4px;
}
.link-pwd {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

/* 有效性状态：语义色（ok 绿 / bad 红 / locked 橙 / 其余灰） */
.link-state {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
}
.link-state--ok { color: var(--success); background: color-mix(in oklab, var(--success) 14%, transparent); }
.link-state--bad { color: var(--danger); background: color-mix(in oklab, var(--danger) 14%, transparent); }
.link-state--locked { color: var(--warning); background: color-mix(in oklab, var(--warning) 14%, transparent); }
.link-state--unsupported, .link-state--uncertain { color: var(--text-muted); background: var(--bg-hover); }

.link-actions {
  flex-shrink: 0;
  display: flex;
  gap: 4px;
}
.link-btn {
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
  transition: background 0.15s ease, color 0.15s ease, transform 0.12s ease;
}
.link-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.link-btn:active:not(:disabled) { transform: scale(0.94); }
.link-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.link-btn:disabled { opacity: 0.5; cursor: wait; }

/* 检测进行中的微型 spinner（transform/opacity 动画，GPU 友好） */
.link-btn__spinner {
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
  .link-btn { transition: none; }
  .link-btn__spinner { animation-duration: 1.6s; }
}

.pan-card__no-link {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
