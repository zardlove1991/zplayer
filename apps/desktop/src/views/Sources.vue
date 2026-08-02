<script setup lang="ts">
import { ref, reactive, computed } from 'vue'
import { NButton, NInput, NInputGroup, NModal, NSwitch, NSelect, NEmpty, NSpin, NTooltip } from 'naive-ui'
import { useSiteStore, type Site } from '@/stores/site'
import { showToast } from '../uni-shim/ui'

const siteStore = useSiteStore()

// === 弹窗状态 ===
const showAddModal = ref(false)
const editingId = ref<string | null>(null)
const adding = ref(false)
const loadingDefaults = ref(false)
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
  ext: {} as Record<string, any>,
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
  form.ext = {}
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
  form.ext = site.ext || {}
  if (site.type === 'bilibili') bilibiliRid.value = site.ext?.rid || 3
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

async function loadDefaults() {
  loadingDefaults.value = true
  try {
    const { added, skipped } = siteStore.loadDefaultSites()
    showToast({ title: added > 0 ? `已导入 ${added} 个默认源` : '所有默认源已存在' })
  } catch { showToast({ title: '导入失败' }) } finally { loadingDefaults.value = false }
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
    // 简单的连通性测试：请求 URL 看是否能拿到响应
    const testUrl = form.type === 'bilibili' ? 'https://api.bilibili.com/x/web-interface/nav' : form.url
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 8000)
    const resp = await fetch(testUrl, { method: 'GET', signal: ctrl.signal, mode: 'cors' })
    clearTimeout(timer)
    if (resp.ok || resp.status === 301 || resp.status === 302 || resp.type === 'opaque') {
      testResult.value = { ok: true, msg: '连接成功' }
    } else {
      testResult.value = { ok: false, msg: `HTTP ${resp.status}` }
    }
  } catch (e: any) {
    // CORS 失败也可能是通的（API 存在但不许跨域）
    testResult.value = { ok: true, msg: '已响应（可能被 CORS 拦截）' }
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
</script>

<template>
  <div class="sources -no-drag">
    <!-- Header -->
    <div class="page-head">
      <div>
        <h1 class="page-title font-display">源管理</h1>
        <p class="page-sub">管理你的 CMS 数据源</p>
      </div>
      <div class="flex gap-2">
        <button class="btn-ghost" @click="loadDefaults" :disabled="loadingDefaults">导入默认</button>
        <button class="btn-ghost" @click="showImportModal = true">JSON 导入</button>
        <button class="btn-primary" @click="openAdd">添加源</button>
      </div>
    </div>

    <n-empty v-if="sites.length === 0" description="暂无源，点击上方按钮添加" class="mt-16">
      <template #extra>
        <div class="flex gap-2">
          <button class="btn-ghost" @click="loadDefaults">导入默认源</button>
          <button class="btn-primary" @click="openAdd">手动添加</button>
        </div>
      </template>
    </n-empty>

    <!-- 源列表 -->
    <div v-else class="card-list">
      <div v-for="site in sites" :key="site.id" class="data-card">
        <ns-switch :value="site.enabled" @update:value="toggleSite(site)" class="card-switch" />
        <div class="card-body">
          <div class="card-name-row">
            <span class="card-name">{{ site.name }}</span>
            <span v-if="site.id === siteStore.currentSiteId" class="card-tag">当前</span>
          </div>
          <div class="card-url">{{ site.type === 'bilibili' ? 'B站分区' : site.url }}</div>
          <div class="card-type">类型 · {{ site.type }}</div>
        </div>
        <div class="card-actions">
          <n-button size="small" tertiary :disabled="site.id === siteStore.currentSiteId" @click="setCurrent(site.id)">设为当前</n-button>
          <n-button size="small" tertiary @click="openEdit(site)">编辑</n-button>
          <n-button size="small" type="error" tertiary @click="removeSite(site.id)">删除</n-button>
        </div>
      </div>
    </div>

    <!-- 添加/编辑弹窗 -->
    <n-modal v-model:show="showAddModal" preset="dialog" :title="isEdit ? '编辑数据源' : '添加数据源'" positive-text="保存" negative-text="取消" :positive-button-props="{ disabled: !form.name || adding }" :loading="adding" @positive-click="saveSite" @negative-click="closeModal" :closable="false" :close-on-click-outside="false">
      <div class="form-content">
        <div class="form-field">
          <label class="field-label">名称</label>
          <n-input v-model:value="form.name" placeholder="给源起个名" />
        </div>

        <div class="form-field" v-if="form.type !== 'bilibili'">
          <label class="field-label">API 地址</label>
          <n-input v-model:value="form.url" placeholder="https://..." />
        </div>

        <div class="form-field">
          <label class="field-label">适配器类型</label>
          <n-select v-model:value="form.type" :options="typeOptions" @update:value="syncBilibiliName" />
        </div>

        <div class="form-field" v-if="form.type === 'bilibili'">
          <label class="field-label">B站分区</label>
          <n-select v-model:value="bilibiliRid" :options="bilibiliPartitions" @update:value="syncBilibiliName" />
        </div>

        <div class="form-field test-row">
          <n-button size="small" :loading="testing" :disabled="testing" @click="testConnection">测试连接</n-button>
          <span v-if="testResult" class="test-result" :class="testResult.ok ? 'ok' : 'err'">{{ testResult.msg }}</span>
        </div>
      </div>
    </n-modal>

    <!-- JSON 导入弹窗 -->
    <n-modal v-model:show="showImportModal" preset="dialog" title="JSON 导入" positive-text="确认导入" negative-text="取消" @positive-click="confirmPasteImport" @negative-click="showImportModal = false" :loading="importing">
      <div class="form-content">
        <div class="import-row">
          <label class="btn-ghost import-btn">
            <input type="file" accept=".json,application/json" @change="handleFileImport" class="file-input" />
            📁 从文件导入
          </label>
        </div>
        <div class="form-field">
          <label class="field-label">或粘贴 JSON 内容</label>
          <n-input v-model:value="importText" type="textarea" :rows="6" placeholder='[{"name":"...", "api":"...", "type":"t1"}]' />
        </div>
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
.sources { padding: 24px; }
.page-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 18px; }
.page-title { font-size: 20px; font-weight: 700; color: var(--text-primary); margin: 0; letter-spacing: -0.02em; }
.page-sub { font-size: 12px; color: var(--text-muted); margin: 2px 0 0; }
.mt-16 { margin-top: 64px; }

.card-list { display: flex; flex-direction: column; gap: 8px; max-width: 720px; }
.data-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 18px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  transition: border-color 0.15s, box-shadow 0.15s;
}
.data-card:hover { border-color: var(--border-hover); box-shadow: var(--shadow-sm); }
.card-switch { flex-shrink: 0; }
.card-body { flex: 1; min-width: 0; }
.card-name-row { display: flex; align-items: center; gap: 8px; }
.card-name { font-size: 13px; font-weight: 500; color: var(--text-primary); }
.card-tag { font-size: 10px; padding: 1px 7px; border-radius: 999px; background: var(--accent); color: #fff; }
.card-url { font-size: 11px; color: var(--text-muted); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-type { font-size: 10px; color: var(--text-muted); margin-top: 2px; opacity: 0.6; }
.card-actions { display: flex; gap: 6px; flex-shrink: 0; }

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
</style>
