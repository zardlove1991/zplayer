<script setup lang="ts">
import { ref, reactive, computed } from 'vue'
import { NButton, NInput, NModal, NSwitch, NSelect, NEmpty, NIcon } from 'naive-ui'
import { AddOutline, FolderOpenOutline } from '@vicons/ionicons5'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import { useSiteStore, type Site } from '@zplayer/shared/video'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { useSiteHealth } from '@/composables/useSiteHealth'
import { useSiteHealthStore, type SiteHealth } from '@/stores/site-health'

withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

const siteStore = useSiteStore()
const siteHealthStore = useSiteHealthStore()
const { runCheck, checkOne, checkAllInBackground } = useSiteHealth()

// 类型 → 颜色/标签 映射（通道卡视觉）
const TYPE_META: Record<string, { label: string, color: string }> = {
  't0': { label: 'XML', color: '#38bdf8' },
  't1': { label: 'JSON', color: '#34d399' },
  't3-alist': { label: 'Alist', color: '#f59e0b' },
  't3-appys-v2': { label: 'AppYS', color: '#a78bfa' },
  't4-catvod': { label: 'CatVod', color: '#f472b6' },
  't4-drpys': { label: 'DrpyS', color: '#22d3ee' },
  't4-drpyjs0': { label: 'DrpyJS', color: '#2dd4bf' },
  'bilibili': { label: 'B站', color: '#fb7185' },
}
const typeMeta = (t: string) => TYPE_META[t] || { label: t, color: 'var(--text-muted)' }

// === 弹窗状态 ===
const showAddModal = ref(false)
const editingId = ref<string | null>(null)
const adding = ref(false)
const showImportModal = ref(false)
const importText = ref('')
const importing = ref(false)

// === 测试连接状态 ===
const testing = ref(false)
const testResult = ref<{ ok: boolean, msg: string } | null>(null)

// === 表单 ===
const form = reactive({
  name: '',
  url: '',
  type: 't4-drpys' as Site['type'],
  enabled: true,
  ext: '' as string | Record<string, any>,
})
const bilibiliRid = ref(3)

const typeOptions = [
  { label: 'XML 源 (t0)', value: 't0' },
  { label: 'JSON 源 (t1)', value: 't1' },
  { label: 'Alist (t3)', value: 't3-alist' },
  { label: 'AppYS-V2 (t3)', value: 't3-appys-v2' },
  { label: 'Catvod (t4)', value: 't4-catvod' },
  { label: 'DrpyS (t4)', value: 't4-drpys' },
  { label: 'DrpyJS0 (t4)', value: 't4-drpyjs0' },
  { label: 'Bilibili', value: 'bilibili' },
]

const bilibiliPartitions = [
  { label: '音乐', value: 3 },
  { label: '番剧', value: 1 },
  { label: '电视剧', value: 11 },
  { label: '电影', value: 23 },
  { label: '纪录片', value: 177 },
  { label: '影视', value: 181 },
  { label: '数码', value: 95 },
  { label: '知识', value: 36 },
  { label: '科技', value: 188 },
  { label: '娱乐', value: 5 },
  { label: '生活', value: 160 },
  { label: '鬼畜', value: 119 },
]

const isEdit = computed(() => !!editingId.value)

// B站分区变化时自动命名
function syncBilibiliName() {
  if (form.type === 'bilibili') {
    const label = bilibiliPartitions.find(p => p.value === bilibiliRid.value)?.label || '音乐'
    if (!form.name || form.name.startsWith('B站·')) {
      form.name = `B站·${label}`
    }
  }
}

function resetForm() {
  form.name = ''
  form.url = ''
  form.type = 't4-drpys'
  form.enabled = true
  form.ext = ''
  bilibiliRid.value = 3
  testResult.value = null
  editingId.value = null
}

function openAdd() {
  resetForm()
  showAddModal.value = true
}

function openEdit(site: Site) {
  editingId.value = site.id
  form.name = site.name
  form.url = site.url
  form.type = site.type
  form.enabled = site.enabled
  form.ext = site.ext || ''
  if (site.type === 'bilibili') bilibiliRid.value = (typeof site.ext === 'object' && site.ext ? site.ext.rid : undefined) || 3
  testResult.value = null
  showAddModal.value = true
}

function closeModal() {
  showAddModal.value = false
  resetForm()
}

async function saveSite() {
  if (!form.name.trim()) { showToast({ title: '请填写名称' }); return }
  if (form.type !== 'bilibili' && !form.url.trim()) { showToast({ title: '请填写 URL' }); return }
  adding.value = true
  try {
    const ext = form.type === 'bilibili' ? { rid: bilibiliRid.value } : form.ext
    if (isEdit.value) {
      siteStore.updateSite(editingId.value!, { ...form, ext })
      showToast({ title: '已保存' })
    } else {
      siteStore.addSite({ id: `site_${Date.now()}`, ...form, ext })
      showToast({ title: '已添加' })
    }
    closeModal()
  } finally { adding.value = false }
}

function removeSite(id: string) {
  siteStore.removeSite(id)
  showToast({ title: '已删除' })
}

function toggleSite(site: Site) {
  siteStore.updateSite(site.id, { enabled: !site.enabled })
}

function setCurrent(id: string) {
  siteStore.setCurrentSite(id)
  showToast({ title: '已切换当前源' })
}

// === 测试连接 ===
async function testConnection() {
  if (form.type !== 'bilibili' && !form.url.trim()) {
    showToast({ title: '请先填写地址' })
    return
  }
  testing.value = true
  testResult.value = null
  try {
    const ext = form.type === 'bilibili' ? { rid: bilibiliRid.value } : form.ext
    const result = await runCheck({
      id: '__preview__',
      name: form.name || '未保存源',
      url: form.url,
      type: form.type,
      enabled: true,
      ext,
    })
    const list = result.capabilities?.list || '-'
    const search = result.capabilities?.search || '-'
    testResult.value = {
      ok: result.status !== 'unhealthy',
      msg: `${result.latencyMs || 0}ms · 列表 ${list} · 搜索 ${search}`,
    }
  } finally {
    testing.value = false
  }
}

// === JSON 导入 ===
const desktopTypeMap: Record<number, Site['type']> = {
  0: 't0', 1: 't1', 3: 't3-alist', 4: 't4-drpys',
}

function normalizeImport(raw: any): Site[] {
  let list: any[] = []
  if (Array.isArray(raw)) list = raw
  else if (raw.site && Array.isArray(raw.site)) list = raw.site
  else return []
  return list
    .map((s: any) => ({
      id: s.id || `site_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: s.name || '',
      url: s.api || s.url || '',
      type: (typeof s.type === 'number' ? desktopTypeMap[s.type] : s.type) || 't1',
      enabled: s.isActive ?? s.enabled ?? true,
    }))
    .filter((s: Site) => s.name && (s.url || s.type === 'bilibili'))
}

function handleFileImport(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result as string)
      handleImport(data)
    } catch { showToast({ title: 'JSON 格式错误' }) }
  }
  reader.readAsText(file)
}

function handleImport(data: any) {
  const sites = normalizeImport(data)
  if (sites.length === 0) { showToast({ title: '未找到有效数据源' }); return }
  siteStore.importSites(sites)
  showToast({ title: `导入 ${sites.length} 个` })
  showImportModal.value = false
  importText.value = ''
}

function confirmPasteImport() {
  if (!importText.value.trim()) { showToast({ title: '请粘贴 JSON' }); return }
  importing.value = true
  try {
    handleImport(JSON.parse(importText.value))
  } catch { showToast({ title: 'JSON 格式错误' }) } finally { importing.value = false }
}

const sites = computed(() => siteStore.sites)
const enabledCount = computed(() => sites.value.filter(s => s.enabled).length)
const checkingAny = computed(() => Object.keys(siteHealthStore.isChecking).length > 0)
const hasHealthySource = computed(() => siteStore.enabledSites.some(site => siteHealthStore.results[site.id]?.status === 'healthy'))

async function checkSite(site: Site) {
  const result = await checkOne(site.id)
  if (!result) return
  showToast({
    title: result.status === 'unhealthy' ? `${site.name} 不可用` : `${site.name} ${result.latencyMs || 0}ms`,
    icon: result.status === 'unhealthy' ? 'error' : 'success',
  })
}

async function runAllChecks() {
  if (!sites.value.length || checkingAny.value) return
  await checkAllInBackground()
  showToast({ title: '源测速完成', icon: 'success' })
}

function useFastestSource() {
  const candidates = siteStore.enabledSites
    .map(site => ({ site, result: siteHealthStore.results[site.id] }))
    .filter(item => item.result?.status === 'healthy')
    .sort((a, b) => (a.result?.latencyMs || Infinity) - (b.result?.latencyMs || Infinity))
  const fastest = candidates[0]?.site
  if (!fastest) {
    showToast({ title: '暂无健康源', icon: 'warning' })
    return
  }
  setCurrent(fastest.id)
}

function healthOf(siteId: string): SiteHealth | undefined {
  return siteHealthStore.results[siteId]
}

function healthDotClass(siteId: string): string {
  const status = healthOf(siteId)?.status
  if (status === 'healthy') return 'healthy'
  if (status === 'degraded') return 'degraded'
  if (status === 'unhealthy') return 'unhealthy'
  return 'unknown'
}

function healthText(siteId: string): string {
  const result = healthOf(siteId)
  if (!result) return '未测速'
  if (result.status === 'healthy') return `健康 · ${result.latencyMs || 0}ms`
  if (result.status === 'degraded') return `部分可用 · ${result.latencyMs || 0}ms`
  if (result.status === 'unhealthy') return '不可用'
  return '未测速'
}
</script>

<template>
  <div class="sources" :class="{ 'sources--embedded': embedded }">
    <!-- 操作按钮常显：embedded 模式（TV 设置页）下若藏掉这排按钮，
         已有源后就再没有「添加源 / JSON 导入」入口（desktop 继承缺陷，TV 是主管理路径必须修）。
         embedded 用紧凑工具栏而非完整 PageHeader，避免与设置页自身的页头叠成双头。 -->
    <template v-if="!embedded">
      <PageHeader kicker="数据通道" title="源管理" description="管理你的 CMS 数据通道">
        <template #side>
          <button class="btn-ghost" v-tv-focus @click="showImportModal = true">
            <n-icon :size="15"><FolderOpenOutline /></n-icon>
            JSON 导入
          </button>
          <button v-if="sites.length" class="btn-ghost" v-tv-focus :disabled="checkingAny" @click="runAllChecks">
            全部测速
          </button>
          <button v-if="hasHealthySource" class="btn-ghost" v-tv-focus @click="useFastestSource">
            用最快源
          </button>
          <button class="btn-primary" v-tv-focus @click="openAdd">
            <n-icon :size="15"><AddOutline /></n-icon>
            添加源
          </button>
        </template>
      </PageHeader>
    </template>
    <div v-else class="embedded-toolbar">
      <button class="btn-ghost" v-tv-focus @click="showImportModal = true">
        <n-icon :size="15"><FolderOpenOutline /></n-icon>
        JSON 导入
      </button>
      <button v-if="sites.length" class="btn-ghost" v-tv-focus :disabled="checkingAny" @click="runAllChecks">
        全部测速
      </button>
      <button v-if="hasHealthySource" class="btn-ghost" v-tv-focus @click="useFastestSource">
        用最快源
      </button>
      <button class="btn-primary" v-tv-focus @click="openAdd">
        <n-icon :size="15"><AddOutline /></n-icon>
        添加源
      </button>
    </div>

    <!-- 统计概览 -->
    <div v-if="sites.length" class="source-stats">
      <div class="stat-item">
        <span class="stat-value">{{ sites.length }}</span>
        <span class="stat-label">数据源</span>
      </div>
      <div class="stat-item">
        <span class="stat-value">{{ enabledCount }}</span>
        <span class="stat-label">已启用</span>
      </div>
      <div class="stat-item stat-item--name">
        <span class="stat-value stat-value--name">{{ siteStore.currentSite?.name || '未设置' }}</span>
        <span class="stat-label">当前使用</span>
      </div>
    </div>

    <n-empty v-if="sites.length === 0" description="暂无源，点击上方按钮添加" class="mt-16">
      <template #extra>
        <div class="flex gap-2">
          <button class="btn-primary" v-tv-focus @click="openAdd">手动添加</button>
        </div>
        <div class="default-hint">支持手动添加或粘贴 JSON 批量导入（TVBox 本地脚本为桌面端功能）</div>
      </template>
    </n-empty>

    <!-- 通道卡片网格 -->
    <div v-else class="card-grid">
      <div
        v-for="(site, idx) in sites"
        :key="site.id"
        class="data-card"
        v-tv-focus
        :class="{ 'is-off': !site.enabled, 'is-current': site.id === siteStore.currentSiteId }"
        :style="{ '--i': idx }"
      >
        <span class="type-bar" :style="{ background: typeMeta(site.type).color }"></span>

        <div class="card-head">
          <div class="card-title-row">
            <span class="card-name">{{ site.name }}</span>
            <span class="type-badge" :style="{ color: typeMeta(site.type).color, borderColor: `color-mix(in srgb, ${typeMeta(site.type).color} 40%, transparent)`, background: `color-mix(in srgb, ${typeMeta(site.type).color} 12%, transparent)` }">
              {{ typeMeta(site.type).label }}
            </span>
            <span v-if="site.id === siteStore.currentSiteId" class="card-tag">当前</span>
          </div>
          <n-switch :value="site.enabled" v-tv-focus @update:value="toggleSite(site)" size="small" class="card-switch" />
        </div>

        <div class="card-url">{{ site.type === 'bilibili' ? 'B站分区 · ' + (typeof site.ext === 'object' ? (site.ext?.rid || '音乐') : '音乐') : site.url }}</div>

        <div class="health-line">
          <span class="health-dot" :class="healthDotClass(site.id)"></span>
          <span class="health-text">{{ healthText(site.id) }}</span>
          <n-button
            size="tiny"
            quaternary
            v-tv-focus
            :loading="siteHealthStore.isSiteChecking(site.id)"
            :disabled="!site.enabled || checkingAny"
            @click="checkSite(site)"
          >测速</n-button>
        </div>

        <div class="card-foot">
          <span class="status-dot" :class="{ on: site.enabled }"></span>
          <span class="status-text">{{ site.enabled ? '已启用' : '已停用' }}</span>
          <div class="card-actions">
            <n-button size="tiny" secondary v-tv-focus :disabled="site.id === siteStore.currentSiteId" @click="setCurrent(site.id)">设为当前</n-button>
            <n-button size="tiny" secondary v-tv-focus @click="openEdit(site)">编辑</n-button>
            <n-button size="tiny" type="error" secondary v-tv-focus @click="removeSite(site.id)">删除</n-button>
          </div>
        </div>
      </div>
    </div>

    <!-- 添加/编辑弹窗 -->
    <n-modal v-model:show="showAddModal" preset="dialog" :title="isEdit ? '编辑数据源' : '添加数据源'" positive-text="保存" negative-text="取消" :positive-button-props="{ disabled: !form.name || adding }" :loading="adding" @positive-click="saveSite" @negative-click="closeModal" :closable="false" :close-on-click-outside="false">
      <div class="form-content">
        <div class="form-field">
          <label class="field-label">名称</label>
          <n-input v-model:value="form.name" v-tv-focus placeholder="给源起个名" />
        </div>

        <div class="form-field" v-if="form.type !== 'bilibili'">
          <label class="field-label">API 地址</label>
          <n-input v-model:value="form.url" v-tv-focus placeholder="https://..." />
        </div>

        <div class="form-field">
          <label class="field-label">适配器类型</label>
          <n-select v-model:value="form.type" v-tv-focus :options="typeOptions" @update:value="syncBilibiliName" />
        </div>

        <div class="form-field" v-if="form.type === 'bilibili'">
          <label class="field-label">B站分区</label>
          <n-select v-model:value="bilibiliRid" v-tv-focus :options="bilibiliPartitions" @update:value="syncBilibiliName" />
        </div>

        <div class="form-field test-row">
          <n-button size="small" v-tv-focus :loading="testing" :disabled="testing" @click="testConnection">测试连接</n-button>
          <span v-if="testResult" class="test-result" :class="testResult.ok ? 'ok' : 'err'">{{ testResult.msg }}</span>
        </div>
      </div>
    </n-modal>

    <!-- JSON 导入弹窗 -->
    <n-modal v-model:show="showImportModal" preset="dialog" title="JSON 导入" positive-text="确认导入" negative-text="取消" @positive-click="confirmPasteImport" @negative-click="showImportModal = false" :loading="importing">
      <div class="form-content">
        <div class="import-row">
          <label class="btn-ghost import-btn" v-tv-focus>
            <input type="file" accept=".json,application/json" @change="handleFileImport" class="file-input" />
            <n-icon :size="15"><FolderOpenOutline /></n-icon>
            从文件导入
          </label>
        </div>
        <div class="form-field">
          <label class="field-label">或粘贴 JSON 内容</label>
          <n-input v-model:value="importText" v-tv-focus type="textarea" :rows="6" placeholder='[{"name":"...", "api":"...", "type":"t1"}]' />
        </div>
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
.sources { padding: 24px 28px 32px; }
.sources--embedded { padding: 0; }
/* embedded（TV 设置页）模式下的紧凑操作行 */
.embedded-toolbar {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-bottom: 14px;
}
.mt-16 { margin-top: 64px; }

/* === 统计概览 === */
.source-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 18px;
}
.stat-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: 12px 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.stat-item--name {
  align-items: flex-start;
}
.stat-value {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.stat-value--name {
  font-size: 14px;
  font-weight: 600;
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.stat-label {
  font-size: 11px;
  color: var(--text-muted);
}

/* === 通道卡片网格 === */
.card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 14px; }

.data-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px 14px;
  background: linear-gradient(160deg, var(--bg-surface) 0%, var(--bg-elevated) 100%);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  overflow: hidden;
  transition: transform 0.25s, box-shadow 0.25s, border-color 0.25s, opacity 0.25s;
  animation: cardIn 0.4s ease both;
  animation-delay: calc(var(--i, 0) * 45ms);
}
@keyframes cardIn {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: translateY(0); }
}
.data-card:hover,
.data-card.tv-focused {
  transform: translateY(-3px);
  box-shadow: 0 10px 28px rgba(0,0,0,0.45);
  border-color: var(--border-hover);
}
.data-card.is-current {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent-glow), 0 6px 20px rgba(0,0,0,0.35);
}
.data-card.is-off { opacity: 0.62; }
.data-card.is-off:hover { opacity: 0.85; }

/* 左侧类型色条 */
.type-bar {
  position: absolute;
  top: 0; bottom: 0; left: 0;
  width: 3px;
  border-radius: 3px 0 0 3px;
}

/* 卡片头部 */
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.card-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.card-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.type-badge {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid;
}
.card-tag {
  flex-shrink: 0;
  font-size: 10px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-weight: 600;
}
.card-switch { flex-shrink: 0; }

.card-url {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding-left: 4px;
  border-left: 2px solid var(--border);
}

.health-line {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  margin: -3px 0 0 4px;
}
.health-dot {
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--text-disabled);
}
.health-dot.healthy { background: var(--success); }
.health-dot.degraded { background: #f59e0b; }
.health-dot.unhealthy { background: var(--danger); }
.health-text {
  min-width: 0;
  flex: 1;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 卡片底部：状态 + 操作 */
.card-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.status-dot {
  width: 7px; height: 7px;
  border-radius: 50%;
  background: var(--text-disabled);
  flex-shrink: 0;
}
.status-dot.on {
  background: var(--success);
  box-shadow: 0 0 8px color-mix(in srgb, var(--success) 60%, transparent);
  animation: pulse 2s ease infinite;
}
@keyframes pulse {
  0%, 100% { box-shadow: 0 0 4px color-mix(in srgb, var(--success) 40%, transparent); }
  50% { box-shadow: 0 0 10px color-mix(in srgb, var(--success) 70%, transparent); }
}
.status-text { font-size: 11px; color: var(--text-muted); }
.card-actions { margin-left: auto; display: flex; gap: 6px; flex-shrink: 0; }

/* Form */
.form-content { display: flex; flex-direction: column; gap: 14px; padding-top: 8px; }
.form-field { display: flex; flex-direction: column; gap: 6px; }
.field-label { font-size: 12px; color: var(--text-muted); font-weight: 500; }
.test-row { flex-direction: row; align-items: center; gap: 12px; }
.test-result { font-size: 12px; }
.test-result.ok { color: var(--success); }
.test-result.err { color: var(--danger); }

.import-row { display: flex; }
.import-btn { position: relative; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.file-input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }

.flex { display: flex; }
.gap-2 { gap: 8px; }
.default-hint { margin-top: 10px; font-size: 12px; color: var(--text-muted); }
</style>
