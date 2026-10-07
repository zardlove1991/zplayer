<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NEmpty, NInput, NModal, NPopover, NSelect, NTag, useMessage } from 'naive-ui'
import { AddOutline, ShareOutline, TrashOutline } from '@vicons/ionicons5'
import { useNovelSourceStore, getAllNovelSites, useNovelSourceHealthStore, useNovelSourceHealth, novelDotClassFor, summarizeNovelHealth, novelFormatRelativeTime, type NovelSiteDescriptor } from '@zplayer/shared/novel'

const novelSource = useNovelSourceStore()
const message = useMessage()

// === 源健康（C13 收编：健康栈在 shared，桌面源管理面板对齐 mobile 补 UI）===
const healthStore = useNovelSourceHealthStore()
const { checkOne } = useNovelSourceHealth()

/** 规则源 key = origin 清洗（与 shared RuleBasedAdapter 保持一致） */
function ruleKeyFromOrigin(origin: string): string {
  return origin.replace(/^https?:\/\//, '').replace(/[./]/g, '_').replace(/_+$/, '')
}

/** key → 真实 origin（删除时需要原始 origin） */
const customOriginByKey = computed(() => {
  const m = new Map<string, string>()
  for (const r of novelSource.customRules) m.set(ruleKeyFromOrigin(r.origin), r.origin)
  return m
})

type SourceKind = 'custom'

const sites = computed(() =>
  getAllNovelSites().map(s => ({ ...s, kind: 'custom' as const })),
)

const stats = computed(() => ({
  imported: sites.value.filter(s => s.kind === 'custom').length,
  custom: sites.value.filter(s => s.kind === 'custom').length,
}))
/** 可手动切换的「当前书源」：搜索入口优先 + 榜单/分类浏览数据源，空 = 自动按序竞速 */
const currentSourceOptions = computed(() =>
  sites.value
    .filter(s => s.capabilities.search || s.capabilities.rank || s.capabilities.category)
    .map(s => ({ label: `${s.name}（${s.key}）`, value: s.key })),
)
function onCurrentSourceChange(value: string | null) {
  novelSource.setCurrentSourceKey(value || '')
}
// 当前书源被删除/清空时自动复位为自动选择
watch(sites, (list) => {
  if (novelSource.currentSourceKey && !list.some(s => s.key === novelSource.currentSourceKey)) novelSource.setCurrentSourceKey('')
})

const KIND_META: Record<SourceKind, { label: string, color: string }> = {
  custom: { label: '插件/自定义规则', color: '#f59e0b' },
}

function capLabels(site: NovelSiteDescriptor): string[] {
  const c = site.capabilities
  return [
    c.search && '搜索',
    c.detail && '详情',
    c.read && '阅读',
    c.rank && '排行',
    c.category && '分类',
  ].filter(Boolean) as string[]
}

// === 导入 / 导出 / 删除 ===
const showImport = ref(false)
const importText = ref('')
const importing = ref(false)

function doImport() {
  if (!importText.value.trim()) { message.warning('请粘贴规则 JSON'); return }
  importing.value = true
  try {
    const added = novelSource.importRules(importText.value)
    if (added > 0) {
      message.success(`导入 ${added} 个自定义书源`)
      showImport.value = false
      importText.value = ''
    } else {
      message.warning('没有新增（已存在或 JSON 格式无效）')
    }
  } catch (e: any) {
    message.error(`导入失败：${e?.message || 'JSON 格式错误'}`)
  } finally { importing.value = false }
}

function exportRules() {
  if (!novelSource.customRules.length) { message.info('暂无自定义书源可导出'); return }
  const json = novelSource.exportRules()
  navigator.clipboard.writeText(json)
    .then(() => message.success('已复制自定义书源到剪贴板'))
    .catch(() => message.error('复制失败'))
}

function removeRule(key: string) {
  const origin = customOriginByKey.value.get(key)
  if (!origin) return
  novelSource.removeRule(origin)
  message.success('已删除自定义书源')
}

function clearRules() {
  novelSource.clearCustomRules()
  message.success('已清空自定义书源')
}
</script>

<template>
  <div class="source-manager">
    <!-- 当前书源（搜索入口优先 / 榜单/分类浏览数据源） -->
    <div class="sm-current">
      <span class="sm-current-label">当前书源（搜索入口 / 榜单 / 分类）</span>
      <n-select
        :value="novelSource.currentSourceKey"
        :options="currentSourceOptions"
        size="small"
        clearable
        placeholder="自动选择（按顺序尝试可用书源）"
        style="max-width: 340px;"
        @update:value="onCurrentSourceChange"
      />
      <span class="sm-current-hint">指定源失败会自动回退到下一个可用书源</span>
    </div>

    <!-- 统计 + 操作 -->
    <div class="sm-header">
      <div class="sm-stats">
        <span class="sm-stat"><b>{{ stats.imported }}</b> 插件/自定义</span>
        <span class="sm-stat sm-stat--total">共 {{ sites.length }} 个注册书源</span>
      </div>
      <div class="sm-actions">
        <n-button size="small" @click="exportRules">
          <template #icon><n-icon :size="14"><ShareOutline /></n-icon></template>
          导出自定义
        </n-button>
        <n-button size="small" type="error" ghost :disabled="!novelSource.customRules.length" @click="clearRules">
          <template #icon><n-icon :size="14"><TrashOutline /></n-icon></template>
          清空自定义
        </n-button>
        <n-button size="small" type="primary" @click="showImport = true">
          <template #icon><n-icon :size="14"><AddOutline /></n-icon></template>
          导入规则
        </n-button>
      </div>
    </div>

    <div class="set-hint">书源由聚合插件导入或手动添加，规则保存在本地，可导出备份/同步。</div>

    <!-- 书源列表 -->
    <div v-if="sites.length" class="sm-list">
      <div v-for="site in sites" :key="site.key" class="sm-row">
        <div class="sm-row-main">
          <n-popover trigger="click" placement="top">
            <template #trigger>
              <span class="health-dot" :class="novelDotClassFor(site.key, healthStore.results)" />
            </template>
            <div class="health-tooltip">
              <template v-if="healthStore.results[site.key]">
                <div class="tt-status">{{ summarizeNovelHealth(healthStore.results[site.key]) }}</div>
                <div class="tt-time">检测于 {{ novelFormatRelativeTime(healthStore.results[site.key].checkedAt) }}</div>
              </template>
              <div v-else class="tt-unknown">未检测</div>
              <n-button
                size="tiny"
                :loading="healthStore.isCheckingId(site.key)"
                @click="checkOne(site.key)"
              >重新检测</n-button>
            </div>
          </n-popover>
          <span class="sm-name">{{ site.name }}</span>
          <n-tag v-if="site.key === novelSource.currentSourceKey" size="small" :bordered="false" type="primary">当前</n-tag>
          <n-tag size="small" :bordered="false" :color="{ color: `color-mix(in srgb, ${KIND_META[site.kind].color} 14%, transparent)`, textColor: KIND_META[site.kind].color }">
            {{ KIND_META[site.kind].label }}
          </n-tag>
          <span class="sm-key">{{ site.key }}</span>
        </div>
        <div class="sm-row-side">
          <span v-for="label in capLabels(site)" :key="label" class="cap-badge">{{ label }}</span>
          <n-button v-if="site.kind === 'custom'" size="tiny" type="error" secondary @click="removeRule(site.key)">删除</n-button>
        </div>
      </div>
    </div>
    <n-empty v-else description="暂无书源" size="small" style="padding: 32px 0;" />

    <!-- 导入弹窗 -->
    <n-modal v-model:show="showImport" preset="dialog" title="导入规则书源" positive-text="导入" negative-text="取消" :positive-button-props="{ disabled: !importText.trim() }" :loading="importing" @positive-click="doImport" @negative-click="showImport = false">
      <div class="form-field">
        <label class="field-label">粘贴规则 JSON（单个对象或数组，按 origin 去重）</label>
        <n-input v-model:value="importText" type="textarea" :rows="8" placeholder='[{"name":"示例书源","origin":"https://example.com","search":{...}}]' />
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
.source-manager { padding: 4px 0 8px; }
.sm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.sm-stats { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.sm-current {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  padding: 10px 14px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.sm-current-label { font-size: 12px; color: var(--text-secondary); font-weight: 600; white-space: nowrap; }
.sm-current-hint { font-size: 11px; color: var(--text-muted); }
.sm-stat { font-size: 12px; color: var(--text-secondary); }
.sm-stat b { color: var(--text-primary); font-size: 14px; font-variant-numeric: tabular-nums; }
.sm-stat--total { color: var(--text-muted); }
.sm-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.sm-list { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
.sm-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.sm-row-main { display: flex; align-items: center; gap: 8px; min-width: 0; }
/* 源健康点（对齐 Novel.vue 阅读页 pill 的 dot 口径） */
.health-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--text-disabled);
  cursor: pointer;
}
.health-dot.dot-healthy { background: var(--success); }
.health-dot.dot-degraded { background: #f59e0b; }
.health-dot.dot-unhealthy { background: var(--danger); }
.health-tooltip { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; max-width: 260px; }
.tt-status { font-size: 12px; color: var(--text-primary); word-break: break-all; }
.tt-time { font-size: 11px; color: var(--text-muted); }
.tt-unknown { font-size: 12px; color: var(--text-muted); }
.sm-name { font-size: 13px; font-weight: 600; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sm-key { font-size: 11px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 220px; }
.sm-row-side { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.cap-badge {
  font-size: 10px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--text-secondary);
  background: var(--bg-elevated);
}
.form-field { display: flex; flex-direction: column; gap: 6px; }
.field-label { font-size: 12px; color: var(--text-muted); font-weight: 500; }
</style>
