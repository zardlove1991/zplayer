<script setup lang="ts">
// 单条配置订阅卡（OD tvbox-import.html .sub-card）：状态 pill / 启用开关 /
// 同步 / 更多菜单（清理导入源、删除订阅）/ URL 复制 / 上次同步明细 /
// 跳过列表 / 导入范围 / 自动同步间隔。纯展示 + emit，编排在 useTvboxImport。
import { computed, h, ref } from 'vue'
import { NDropdown, NIcon } from 'naive-ui'
import type { DropdownOption } from 'naive-ui'
import {
  CheckmarkOutline,
  ChevronDownOutline,
  CloseOutline,
  CopyOutline,
  EllipsisHorizontalOutline,
  RefreshOutline,
  TimeOutline,
  TrashOutline,
} from '@vicons/ionicons5'
import type { TvboxSubscription } from '@zplayer/shared/tvbox'

defineOptions({ name: 'TvboxSubscriptionCard' })

const props = defineProps<{
  sub: TvboxSubscription
  syncing: boolean
}>()

const emit = defineEmits<{
  sync: []
  toggleEnabled: []
  toggleSites: []
  toggleLives: []
  toggleAuto: []
  setInterval: [minutes: number]
  copy: []
  cleanup: []
  remove: []
}>()

/** 自动同步间隔选项（分钟）。每周 = 10080 */
const intervalOptions = [
  { label: '每 6 小时', value: 360 },
  { label: '每 12 小时', value: 720 },
  { label: '每 24 小时', value: 1440 },
  { label: '每周', value: 10080 },
]

const showSkips = ref(false)

const pill = computed(() => {
  if (props.syncing) return { cls: 'busy', text: '同步中' }
  if (!props.sub.enabled) return { cls: '', text: '已停用' }
  if (props.sub.lastSyncAt) return { cls: 'ok', text: '已同步' }
  return { cls: '', text: '待同步' }
})

function fmtTime(ts: number): string {
  const d = new Date(ts)
  const n = new Date()
  const pad = (v: number) => String(v).padStart(2, '0')
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (n.toDateString() === d.toDateString()) return `今天 ${hm}`
  const y = new Date(n)
  y.setDate(n.getDate() - 1)
  if (y.toDateString() === d.toDateString()) return `昨天 ${hm}`
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`
}

const menuOptions: DropdownOption[] = [
  {
    label: '清理导入源',
    key: 'cleanup',
    icon: () => h(NIcon, null, { default: () => h(TrashOutline) }),
  },
  { type: 'divider', key: 'd1' },
  {
    label: '删除订阅',
    key: 'remove',
    icon: () => h(NIcon, null, { default: () => h(CloseOutline) }),
    props: { class: 'tvbox-menu-danger' },
  },
]

function onMenuSelect(key: string) {
  if (key === 'cleanup') emit('cleanup')
  else if (key === 'remove') emit('remove')
}

function onIntervalChange(e: Event) {
  emit('setInterval', Number((e.target as HTMLSelectElement).value))
}
</script>

<template>
  <article class="sub-card" :class="{ 'is-off': !sub.enabled }">
    <div class="sub-top">
      <div class="sub-ident">
        <h3 class="sub-name" :title="sub.name">{{ sub.name }}</h3>
        <span class="pill" :class="pill.cls"><span class="dot"></span>{{ pill.text }}</span>
      </div>
      <div class="sub-actions">
        <button
          type="button"
          class="rz-toggle"
          :class="{ on: sub.enabled }"
          role="switch"
          :aria-checked="sub.enabled"
          aria-label="启用或停用此订阅"
          title="启用 / 停用"
          @click="emit('toggleEnabled')"
        ></button>
        <button class="sync-btn" type="button" :disabled="!sub.enabled || syncing" @click="emit('sync')">
          <span v-if="syncing" class="spinner-sm" aria-hidden="true"></span>
          <n-icon v-else :size="12"><RefreshOutline /></n-icon>
          <span>{{ syncing ? '同步中' : '同步' }}</span>
        </button>
        <n-dropdown trigger="click" placement="bottom-end" :options="menuOptions" @select="onMenuSelect">
          <button class="icon-btn" type="button" aria-label="更多操作" aria-haspopup="menu">
            <n-icon :size="16"><EllipsisHorizontalOutline /></n-icon>
          </button>
        </n-dropdown>
      </div>
    </div>

    <div class="sub-url">
      <code :title="sub.url">{{ sub.url }}</code>
      <button class="copy-btn" type="button" aria-label="复制配置地址" @click="emit('copy')">
        <n-icon :size="12"><CopyOutline /></n-icon>
      </button>
    </div>

    <div class="sub-meta">
      <template v-if="syncing">
        <span class="inline"><n-icon :size="11"><RefreshOutline /></n-icon>正在读取配置并写入源…</span>
      </template>
      <template v-else-if="sub.lastSyncAt">
        <span class="inline"><n-icon :size="11"><TimeOutline /></n-icon>上次同步 {{ fmtTime(sub.lastSyncAt) }}</span>
        <template v-if="sub.lastResult">
          <span class="metric"><b>{{ sub.lastResult.sitesAdded }}</b> 点播新增 · <b>{{ sub.lastResult.sitesUpdated }}</b> 更新</span>
          <span class="metric"><b>{{ sub.lastResult.livesAdded }}</b> 直播新增 · <b>{{ sub.lastResult.livesUpdated }}</b> 更新</span>
        </template>
        <button
          v-if="sub.lastResult?.skipped.length"
          class="skip-btn"
          type="button"
          :aria-expanded="showSkips"
          @click="showSkips = !showSkips"
        >
          跳过 {{ sub.lastResult.skipped.length }} 个源
          <n-icon :size="11"><ChevronDownOutline /></n-icon>
        </button>
      </template>
      <template v-else>
        <span class="inline">尚未同步，点「同步」拉取源</span>
      </template>
    </div>

    <div v-if="showSkips && sub.lastResult?.skipped.length" class="skip-list">
      <div v-for="(s, i) in sub.lastResult.skipped" :key="i" class="skip-item">
        <b>{{ s.name }}</b>：{{ s.reason }}
      </div>
    </div>

    <div class="sub-controls">
      <div class="control-group">
        <span class="control-label">导入范围</span>
        <button class="scope-btn" type="button" :aria-pressed="sub.importSites" @click="emit('toggleSites')">
          <n-icon v-if="sub.importSites" :size="10"><CheckmarkOutline /></n-icon><span>点播</span>
        </button>
        <button class="scope-btn" type="button" :aria-pressed="sub.importLives" @click="emit('toggleLives')">
          <n-icon v-if="sub.importLives" :size="10"><CheckmarkOutline /></n-icon><span>直播</span>
        </button>
      </div>
      <div class="auto-group">
        <button
          type="button"
          class="rz-toggle auto-toggle"
          :class="{ on: !!sub.autoSync }"
          role="switch"
          :aria-checked="!!sub.autoSync"
          aria-label="自动同步"
          @click="emit('toggleAuto')"
        ></button>
        <span class="auto-label">自动同步</span>
        <span v-if="sub.autoSync" class="select-wrap">
          <select :value="sub.autoSyncIntervalMinutes ?? 720" aria-label="自动同步间隔" @change="onIntervalChange">
            <option v-for="opt in intervalOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
          </select>
          <n-icon :size="10"><ChevronDownOutline /></n-icon>
        </span>
      </div>
    </div>
  </article>
</template>

<style scoped>
.sub-card {
  position: relative;
  padding: 12px 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.sub-card:hover { border-color: var(--border-hover); background: var(--bg-elevated); }
.sub-card.is-off .sub-name { color: var(--text-secondary); }

.sub-top { display: flex; align-items: center; gap: 8px; min-width: 0; }
.sub-ident { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; flex-wrap: wrap; }
.sub-name {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  letter-spacing: -0.005em;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 19px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--text-primary) 2%, transparent);
  color: var(--text-secondary);
  font-size: 10px;
  flex: none;
}
.pill .dot { width: 5px; height: 5px; border-radius: 50%; background: var(--text-muted); flex: none; }
.pill.ok {
  color: color-mix(in oklab, var(--success) 78%, var(--text-primary));
  border-color: color-mix(in oklab, var(--success) 22%, transparent);
  background: color-mix(in oklab, var(--success) 7%, transparent);
}
.pill.ok .dot { background: var(--success); box-shadow: 0 0 6px color-mix(in oklab, var(--success) 45%, transparent); }
.pill.busy {
  color: var(--accent-text);
  border-color: color-mix(in oklab, var(--accent) 36%, transparent);
  background: var(--accent-bg);
}
.pill.busy .dot { background: var(--accent-text); animation: tvbox-pulse 1s ease-in-out infinite; }
@keyframes tvbox-pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }

.sub-actions { margin-left: auto; display: flex; align-items: center; gap: 6px; flex: none; }

.sync-btn {
  height: 30px;
  padding: 0 10px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  font-size: 11.5px;
  background: color-mix(in oklab, var(--text-primary) 2%, transparent);
  cursor: pointer;
  flex: none;
  transition: background var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.sync-btn:hover:not(:disabled) {
  background: color-mix(in oklab, var(--text-primary) 5.5%, transparent);
  border-color: var(--border-hover);
  color: var(--text-primary);
}
.sync-btn:disabled { opacity: 0.42; cursor: default; }
.spinner-sm {
  width: 12px;
  height: 12px;
  border: 1.4px solid color-mix(in oklab, var(--text-primary) 28%, transparent);
  border-top-color: var(--text-primary);
  border-radius: 50%;
  animation: tvbox-card-spin 0.8s linear infinite;
}
@keyframes tvbox-card-spin { to { transform: rotate(360deg); } }

.icon-btn {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  flex: none;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.icon-btn:hover { background: color-mix(in oklab, var(--text-primary) 6%, transparent); color: var(--text-primary); }

.sub-url { display: flex; align-items: center; gap: 4px; margin-top: 4px; min-width: 0; }
.sub-url code {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  color: var(--text-muted);
  letter-spacing: 0.01em;
}
.copy-btn {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  flex: none;
  opacity: 0.7;
}
.copy-btn:hover { background: color-mix(in oklab, var(--text-primary) 6%, transparent); color: var(--text-primary); opacity: 1; }

.sub-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 8px;
  font-size: 10.5px;
  color: var(--text-muted);
}
.sub-meta .inline { display: inline-flex; align-items: center; gap: 5px; }
.sub-meta .metric { color: var(--text-secondary); }
.sub-meta .metric b { font-weight: 600; font-variant-numeric: tabular-nums; }

.skip-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 0;
  background: none;
  color: var(--text-secondary);
  font-size: 10.5px;
  border-bottom: 1px dashed var(--border-hover);
  padding: 0 0 1px;
  cursor: pointer;
}
.skip-btn:hover { color: var(--text-primary); }
.skip-btn .n-icon { transition: transform var(--duration-fast) var(--ease-out); }
.skip-btn[aria-expanded="true"] .n-icon { transform: rotate(180deg); }

.skip-list {
  margin-top: 8px;
  padding: 8px 12px;
  max-height: 132px;
  overflow-y: auto;
  background: var(--bg-base);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.skip-item { font-size: 10.5px; line-height: 1.5; color: var(--text-muted); }
.skip-item b { font-weight: 550; color: var(--text-secondary); }

.sub-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  flex-wrap: wrap;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.control-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.control-label { font-size: 10.5px; color: var(--text-muted); }
.scope-btn {
  height: 25px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-muted);
  font-size: 10.5px;
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.scope-btn:hover { border-color: var(--border-hover); color: var(--text-secondary); }
.scope-btn[aria-pressed="true"] {
  background: var(--accent-bg);
  border-color: color-mix(in oklab, var(--accent) 36%, transparent);
  color: var(--accent-text);
}

.auto-group { display: flex; align-items: center; gap: 8px; }
.auto-toggle { width: 32px; height: 18px; }
.auto-toggle::after { width: 12px; height: 12px; top: 2px; left: 2px; }
.auto-toggle.on::after { transform: translateX(14px); }
.auto-label { font-size: 10.5px; color: var(--text-muted); }
.select-wrap { position: relative; display: inline-flex; align-items: center; }
.select-wrap select {
  appearance: none;
  -webkit-appearance: none;
  height: 26px;
  padding: 0 22px 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-base);
  color: var(--text-secondary);
  font-size: 10.5px;
  outline: 0;
  cursor: pointer;
}
.select-wrap .n-icon { position: absolute; right: 6px; color: var(--text-muted); pointer-events: none; }

@media (max-width: 720px) {
  .sub-card { padding: 12px; }
  .sub-top { align-items: flex-start; flex-wrap: wrap; }
  .sub-actions { margin-left: 0; }
}
</style>

<!-- NDropdown teleport 到 body，危险菜单项着色须走全局类（选项 props.class 注入） -->
<style>
.n-dropdown .tvbox-menu-danger .n-dropdown-option-body {
  color: var(--danger) !important;
}
.n-dropdown .tvbox-menu-danger:hover .n-dropdown-option-body {
  color: var(--danger) !important;
  background: color-mix(in oklab, var(--danger) 10%, transparent) !important;
}
</style>