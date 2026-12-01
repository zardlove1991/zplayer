<script setup lang="ts">
import { ref, reactive, computed } from 'vue'
import { NButton, NInput, NInputGroup, NModal, NSelect, NEmpty, NSpin, NTooltip, NIcon } from 'naive-ui'
import { AddOutline, FolderOpenOutline, TerminalOutline, LinkOutline, SpeedometerOutline, PowerOutline, BookmarkOutline } from '@vicons/ionicons5'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import { useSiteStore, buildLocalTvboxSites, probeSite, normalizeProbeTarget, findExistingSite, suggestSiteName, summarizeProbeFailure, summarizeSiteHealth, siteHealthDotClassFor, isSiteHealthStale, isSourceSearchDisabled, describeSourceDisable, type Site, type SiteHealth, type LocalTvboxScript, type ProbeResult } from '@zplayer/shared/video'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { scheduleDataSync } from '@/utils/webdav'
import { useSiteHealth } from '@/composables/useSiteHealth'
import { useSiteHealthStore } from '@/stores/site-health'
import { getDesktopPlatform } from '@/platform/current'
import { getAppPlatformFeatures } from '@zplayer/app-core/platform/context'
import { serializeSitesForExport } from './source-export'

withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

const siteStore = useSiteStore()
// 能力开关（全量构建全部 true；极简构建注入 false 隐藏对应入口）
const features = getAppPlatformFeatures()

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
  'emby': { label: 'Emby', color: '#00a4dc' },
}
const typeMeta = (t: string) => TYPE_META[t] || { label: t, color: 'var(--text-muted)' }

// === 弹窗状态 ===
const showAddModal = ref(false)
const editingId = ref<string | null>(null)
const editingSite = computed(() => siteStore.sites.find(s => s.id === editingId.value) ?? null)
const adding = ref(false)
const showImportModal = ref(false)
const importText = ref('')
const importing = ref(false)
// 导出配置：剪贴板失败时回退只读弹窗（不文件下载，Tauri CSP 禁 blob: 跳转）
const exportText = ref('')
const showExportModal = ref(false)

// === 本地 drpy/TVBox 脚本 ===
const showTvboxModal = ref(false)
const tvboxDir = ref('')
const tvboxScripts = ref<LocalTvboxScript[]>([])
const tvboxScanning = ref(false)
const tvboxBusy = ref(false)

// === 贴 URL 智能装源（Stremio addon 式安装体验） ===
const showProbeModal = ref(false)
const probeUrl = ref('')
const probing = ref(false)
const probeResult = ref<ProbeResult | null>(null)
const selectedWinner = ref(0)
const probeName = ref('')

function openProbeModal() {
  showProbeModal.value = true
}

function resetProbe() {
  probeUrl.value = ''
  probing.value = false
  probeResult.value = null
  selectedWinner.value = 0
  probeName.value = ''
}

async function startProbe() {
  if (probing.value) return
  const check = normalizeProbeTarget(probeUrl.value)
  if (!check.ok) { showToast({ title: check.reason }); return }
  probing.value = true
  probeResult.value = null
  try {
    const result = await probeSite(check.url)
    probeResult.value = result
    if (result.winners.length) {
      selectedWinner.value = 0
      probeName.value = suggestSiteName(result.url)
    } else {
      showToast({ title: '未识别出 CMS 源，可改用手动填写' })
    }
  } catch (e: any) {
    showToast({ title: e?.message || '探测失败' })
  } finally {
    probing.value = false
  }
}

const probeWinnerOptions = computed(() =>
  (probeResult.value?.winners ?? []).map((w, i) => ({
    value: i,
    label: `${typeMeta(w.type).label}${w.form ? ' · ' + w.form : ''} · ${w.categories.length} 个分类`,
  })),
)

const probeDup = computed(() => {
  const r = probeResult.value
  const w = r?.winners[selectedWinner.value]
  return r && w ? findExistingSite(siteStore.sites, r.url, w.type) : undefined
})

function confirmProbeAdd() {
  const r = probeResult.value
  const w = r?.winners[selectedWinner.value]
  if (!r || !w) return
  siteStore.addSite({
    id: `site_${Date.now()}`,
    name: probeName.value.trim() || suggestSiteName(r.url),
    url: r.url,
    type: w.type,
    enabled: true,
    // 探测验证时用的 ext 必须原样入库（alist 两种形态 / appys-v2 的 api 就是 ext，丢了=保存即废源）
    ext: w.ext,
  })
  showToast({ title: '已添加' })
  scheduleDataSync()
  showProbeModal.value = false
  resetProbe()
}
const tvboxServer = ref<{ running: boolean, dir: string, port: number, baseUrl: string }>({ running: false, dir: '', port: 0, baseUrl: '' })

// === 源健康（C13 补齐：视频源健康检测，probe/骨架唯一实现在 shared/video）===
const { checkOne, checkAllInBackground, checkOneInline, restoreSource } = useSiteHealth()
const healthStore = useSiteHealthStore()
const checkingAny = computed(() => Object.keys(healthStore.isChecking).length > 0)

function healthOf(siteId: string): SiteHealth | undefined {
  return healthStore.results[siteId]
}
// 色点委托 shared format（stale 自动降级灰点，与 mobile 同口径）
function healthDotClass(siteId: string): string {
  return siteHealthDotClassFor(siteId, healthStore.results).replace('dot-', '')
}
/** 设计稿状态行拆两段：状态词按健康度着色，ms 走 mono 弱化色 */
function healthStatus(siteId: string): { text: string, cls: string } {
  const result = healthOf(siteId)
  if (!result) return { text: '未测速', cls: '' }
  // 记录超 1h 过期：文案与色点同步降级，避免「灰点 + 健康 · Xms」自相矛盾
  if (isSiteHealthStale(siteId, healthStore.results)) return { text: '已过期 · 点击测速刷新', cls: '' }
  if (result.status === 'healthy') return { text: '健康', cls: 'ok' }
  if (result.status === 'degraded') return { text: '部分可用', cls: 'warn' }
  if (result.status === 'unhealthy') return { text: '不可用', cls: 'bad' }
  return { text: '未测速', cls: '' }
}
function healthMs(siteId: string): string {
  const result = healthOf(siteId)
  if (!result || isSiteHealthStale(siteId, healthStore.results)) return ''
  if (result.status === 'unhealthy') return ''
  return `· ${result.latencyMs || 0}ms`
}
/** 批次 E：是否因连续搜索失败被自动停用 */
function autoDisabledText(siteId: string): string | null {
  return describeSourceDisable(healthStore.results[siteId])
}
function restoreDisabled(site: Site) {
  restoreSource(site.id)
  showToast({ title: `${site.name} 已恢复，下次搜索重新参与` })
}
async function checkSite(site: Site) {
  const result = await checkOne(site.id)
  if (!result) return
  showToast({
    title: result.status === 'unhealthy' ? `${site.name} 不可用` : `${site.name} ${summarizeSiteHealth(result)}`,
    icon: result.status === 'unhealthy' ? 'error' : 'success',
  })
}
async function checkAllSites() {
  if (checkingAny.value) return
  await checkAllInBackground()
  showToast({ title: '源检测完成' })
}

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
  // emby 源的凭据/地址归 设置→Emby 管，编辑对话框仅开放名称（改 type/ext 会生成坏源）
  if (site.type === 'emby') {
    editingId.value = site.id
    form.name = site.name
    form.url = site.url
    form.type = site.type
    form.enabled = site.enabled
    form.ext = site.ext || ''
    testResult.value = null
    showAddModal.value = true
    return
  }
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
    scheduleDataSync()
    closeModal()
  } finally { adding.value = false }
}

function removeSite(id: string) {
  siteStore.removeSite(id)
  showToast({ title: '已删除' })
  scheduleDataSync()
}

function toggleSite(site: Site) {
  siteStore.updateSite(site.id, { enabled: !site.enabled })
  scheduleDataSync()
}

function setCurrent(id: string) {
  siteStore.setCurrentSite(id)
  showToast({ title: '已切换当前源' })
  scheduleDataSync()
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
    // C13：走 shared 视频健康探测（adapter 级 list+search 真联网实测，经注入 HTTP 通道
    // 含 host-policy IPC 分流）。替换原裸 fetch——原实现把任何异常（含 DNS 失败）都判
    // 「已响应（可能被 CORS 拦截）」，成功判定失真且绕开 CORS/超时体系。
    const preview = {
      id: '__preview__',
      name: form.name || '预览源',
      type: form.type,
      url: form.url,
      enabled: true,
      ext: form.type === 'bilibili' ? { rid: bilibiliRid.value } : form.ext,
    } as unknown as Site
    const result = await checkOneInline(preview)
    testResult.value = { ok: result.status !== 'unhealthy', msg: summarizeSiteHealth(result) }
  } catch (e: any) {
    testResult.value = { ok: false, msg: e?.message || '检测失败' }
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
  scheduleDataSync()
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

// === 导出配置 ===
async function exportSites() {
  const text = serializeSitesForExport(siteStore.sites)
  try {
    await navigator.clipboard.writeText(text)
    showToast({ title: `已复制 ${siteStore.sites.length} 个源` })
  } catch {
    exportText.value = text
    showExportModal.value = true
  }
}

function openTvboxModal() {
  showTvboxModal.value = true
  refreshTvboxStatus()
}

async function refreshTvboxStatus() {
  if (!(getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.tvbox)) return
  try {
    const res = await getDesktopPlatform().legacy.invoke<any>('tvbox:server-status')
    if (res?.info) tvboxServer.value = res.info
  } catch {}
}

async function chooseTvboxDir() {
  if (!(getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.tvbox)) { showToast({ title: '仅桌面端可用' }); return }
  tvboxScanning.value = true
  try {
    const pick = await getDesktopPlatform().legacy.invoke<any>('tvbox:select-directory')
    if (pick.canceled || !pick.path) return
    tvboxDir.value = pick.path
    const scan = await getDesktopPlatform().legacy.invoke<any>('tvbox:scan-scripts', pick.path)
    if (!scan.ok) { showToast({ title: scan.error || '扫描失败' }); return }
    tvboxScripts.value = scan.scripts || []
    if (tvboxScripts.value.length === 0) showToast({ title: '未发现 .js/.py 脚本' })
  } catch { showToast({ title: '扫描失败' }) } finally { tvboxScanning.value = false }
}

async function ensureTvboxServer() {
  if (!(getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.tvbox) || !tvboxDir.value) return null
  if (tvboxServer.value.running && tvboxServer.value.dir === tvboxDir.value) return tvboxServer.value
  try {
    const res = await getDesktopPlatform().legacy.invoke<any>('tvbox:start-server', tvboxDir.value)
    tvboxServer.value = res.info
    if (!res.ok) { showToast({ title: res.error || '本地服务启动失败' }); return null }
    return res.info
  } catch { showToast({ title: '本地服务启动失败' }); return null }
}

/** 本地引擎网关地址（含 token）：.js 脚本源走网关翻译 mac-JSON（M3 复活），
 *  拉起失败返回空串（此时 js 源退回旧形态，仅作占位不出数据） */
async function ensureDrpyGatewayUrl(): Promise<string> {
  try {
    const res = await getDesktopPlatform().legacy.invoke<any>('zplayer:drpy:ensure')
    if (res?.ok && res.url && res.token) return `${res.url}/drpy?drpy_token=${res.token}`
  } catch { /* 忽略，走退路 */ }
  return ''
}

async function addTvboxScript(script: LocalTvboxScript) {
  tvboxBusy.value = true
  try {
    const server = await ensureTvboxServer()
    if (!server?.running) return
    const drpyGatewayUrl = await ensureDrpyGatewayUrl()
    const sites = buildLocalTvboxSites([script], { baseUrl: server.baseUrl, drpyGatewayUrl })
    if (!sites.length) { showToast({ title: '脚本配置生成失败' }); return }
    const site = sites[0]
    if (siteStore.sites.some(s => s.id === site.id)) {
      siteStore.updateSite(site.id, { ...site })
      showToast({ title: '已更新本地脚本源' })
    } else {
      siteStore.addSite(site)
      showToast({ title: `已添加 ${site.name}` })
    }
    scheduleDataSync()
  } finally { tvboxBusy.value = false }
}

async function addAllTvboxScripts() {
  if (!tvboxScripts.value.length) return
  tvboxBusy.value = true
  try {
    const server = await ensureTvboxServer()
    if (!server?.running) return
    const drpyGatewayUrl = await ensureDrpyGatewayUrl()
    const sites = buildLocalTvboxSites(tvboxScripts.value, { baseUrl: server.baseUrl, drpyGatewayUrl })
    const existing = new Set(siteStore.sites.map(s => s.id))
    const fresh = sites.filter(s => !existing.has(s.id))
    for (const site of sites) {
      if (existing.has(site.id)) siteStore.updateSite(site.id, { ...site })
    }
    if (fresh.length) siteStore.importSites(fresh)
    scheduleDataSync()
    showToast({ title: `已添加/更新 ${sites.length} 个本地脚本源` })
  } finally { tvboxBusy.value = false }
}

async function stopTvboxServer() {
  if (!(getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.tvbox)) return
  try {
    const res = await getDesktopPlatform().legacy.invoke<any>('tvbox:stop-server')
    if (res?.info) tvboxServer.value = res.info
    showToast({ title: '本地服务已停止' })
  } catch {}
}

const sites = computed(() => siteStore.sites)
const enabledCount = computed(() => sites.value.filter(s => s.enabled).length)
</script>

<template>
  <div class="sources -no-drag" :class="{ 'sources--embedded': embedded }">
    <template v-if="!embedded">
    <PageHeader kicker="数据通道" title="源管理" description="管理你的 CMS 数据通道">
      <template #side>
        <button v-if="features.localTvbox" class="rz-ghost" @click="openTvboxModal">
          <n-icon :size="15"><TerminalOutline /></n-icon>
          本地脚本
        </button>
        <button class="rz-ghost" @click="openProbeModal">
          <n-icon :size="15"><LinkOutline /></n-icon>
          粘贴链接安装
        </button>
        <button class="rz-ghost" @click="showImportModal = true">
          <n-icon :size="15"><FolderOpenOutline /></n-icon>
          JSON 导入
        </button>
        <button class="rz-ghost" @click="exportSites">导出配置</button>
        <button v-if="sites.length" class="rz-ghost" :disabled="checkingAny" @click="checkAllSites">
          全部测速
        </button>
        <button class="rz-cta" @click="openAdd">
          <n-icon :size="15"><AddOutline /></n-icon>
          添加源
        </button>
      </template>
    </PageHeader>
    </template>

    <!-- 内嵌模式（设置页）下的操作行：PageHeader 被 v-if 滤掉，按钮组在这里补齐。
         与上方 PageHeader #side 的按钮保持同步（本地脚本/粘贴链接安装/JSON 导入/添加源）。 -->
    <div v-else class="actions-row">
      <button v-if="features.localTvbox" class="rz-ghost" @click="openTvboxModal">
        <n-icon :size="15"><TerminalOutline /></n-icon>
        本地脚本
      </button>
      <button class="rz-ghost" @click="openProbeModal">
        <n-icon :size="15"><LinkOutline /></n-icon>
        粘贴链接安装
      </button>
      <button class="rz-ghost" @click="showImportModal = true">
        <n-icon :size="15"><FolderOpenOutline /></n-icon>
        JSON 导入
      </button>
      <button class="rz-ghost" @click="exportSites">导出配置</button>
      <button v-if="sites.length" class="rz-ghost" :disabled="checkingAny" @click="checkAllSites">
        全部测速
      </button>
      <button class="rz-cta" @click="openAdd">
        <n-icon :size="15"><AddOutline /></n-icon>
        添加源
      </button>
    </div>

    <!-- 统计概览（设计稿 Stats Row：图标 + mono 值 + 弱化标签） -->
    <div v-if="sites.length" class="source-stats">
      <div class="stat-item">
        <div class="stat-value-row">
          <n-icon :size="13"><ServerOutline /></n-icon>
          <span class="stat-value">{{ sites.length }}</span>
        </div>
        <span class="stat-label">数据源</span>
      </div>
      <div class="stat-item">
        <div class="stat-value-row">
          <n-icon :size="13"><PowerOutline /></n-icon>
          <span class="stat-value">{{ enabledCount }}</span>
        </div>
        <span class="stat-label">已启用</span>
      </div>
      <div class="stat-item stat-item--name">
        <div class="stat-value-row">
          <n-icon :size="13"><BookmarkOutline /></n-icon>
          <span class="stat-value stat-value--name">{{ siteStore.currentSite?.name || '未设置' }}</span>
        </div>
        <span class="stat-label">当前使用</span>
      </div>
    </div>

    <n-empty v-if="sites.length === 0" description="暂无源，点击上方按钮添加" class="mt-16">
      <template #extra>
        <div class="flex gap-2">
          <button class="btn-primary" @click="openAdd">手动添加</button>
          <button v-if="features.localTvbox" class="btn-ghost" @click="openTvboxModal">本地脚本</button>
        </div>
        <div class="default-hint">{{ features.aggregatePlugin ? '请通过「设置 → 聚合插件」加载资源' : '请通过「JSON 导入」添加源' }}</div>
      </template>
    </n-empty>

    <!-- 通道卡片网格（设计稿 Source Card） -->
    <div v-else class="card-grid">
      <div
        v-for="(site, idx) in sites"
        :key="site.id"
        class="data-card"
        :class="{ 'is-off': !site.enabled, 'is-current': site.id === siteStore.currentSiteId }"
        :style="{ '--i': idx }"
      >
        <div class="card-head">
          <div class="card-title-row">
            <span class="card-name">{{ site.name }}</span>
            <span class="type-badge">{{ typeMeta(site.type).label }}</span>
            <span v-if="site.id === siteStore.currentSiteId" class="rz-badge rz-badge--solid">当前</span>
          </div>
          <button
            type="button"
            class="rz-toggle"
            :class="{ on: site.enabled }"
            :aria-pressed="site.enabled"
            :title="site.enabled ? '点击停用' : '点击启用'"
            @click="toggleSite(site)"
          ></button>
        </div>

        <div class="card-url">{{ site.type === 'bilibili' ? 'B站分区 · ' + (typeof site.ext === 'object' ? (site.ext?.rid || '音乐') : '音乐') : site.url }}</div>

        <div class="health-line">
          <span class="health-dot" :class="healthDotClass(site.id)"></span>
          <span class="health-text" :class="healthStatus(site.id).cls">{{ healthStatus(site.id).text }}</span>
          <span v-if="healthMs(site.id)" class="health-ms">{{ healthMs(site.id) }}</span>
          <template v-if="autoDisabledText(site.id)">
            <span class="auto-disabled-badge">已自动停用（{{ autoDisabledText(site.id) }}）</span>
            <button class="rz-mini-chip" @click="restoreDisabled(site)">恢复</button>
          </template>
          <button
            class="rz-mini-chip"
            :disabled="!site.enabled || checkingAny"
            @click="checkSite(site)"
          >测速</button>
        </div>

        <div class="card-divider"></div>
        <div class="card-foot">
          <span class="status-dot" :class="{ on: site.enabled }"></span>
          <span class="status-text">{{ site.enabled ? '已启用' : '已停用' }}</span>
          <div class="card-actions">
            <button class="rz-mini-chip" :disabled="site.id === siteStore.currentSiteId" @click="setCurrent(site.id)">设为当前</button>
            <button class="rz-mini-chip" @click="openEdit(site)">编辑</button>
            <button class="rz-mini-chip danger" @click="removeSite(site.id)">删除</button>
          </div>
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

        <div class="form-field" v-if="editingId && editingSite?.type === 'emby'">
          <label class="field-label">适配器类型</label>
          <n-input value="Emby（服务器管理在 设置 → Emby）" disabled />
        </div>
        <div class="form-field" v-else>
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
            <n-icon :size="15"><FolderOpenOutline /></n-icon>
            从文件导入
          </label>
        </div>
        <div class="form-field">
          <label class="field-label">或粘贴 JSON 内容</label>
          <n-input v-model:value="importText" type="textarea" :rows="6" placeholder='[{"name":"...", "api":"...", "type":"t1"}]' />
        </div>
      </div>
    </n-modal>

    <!-- 导出配置弹窗（剪贴板失败时的只读回退） -->
    <n-modal v-model:show="showExportModal" preset="dialog" title="复制源配置" positive-text="关闭" :show-icon="false" @positive-click="showExportModal = false">
      <div class="form-content">
        <div class="form-field">
          <label class="field-label">剪贴板不可用，请手动全选复制以下 JSON（可直接回填「JSON 导入」）</label>
          <n-input v-model:value="exportText" type="textarea" :rows="10" readonly />
        </div>
      </div>
    </n-modal>

    <!-- 贴 URL 智能装源弹窗 -->
    <n-modal v-model:show="showProbeModal" preset="dialog" title="粘贴链接安装源" positive-text="添加该源" negative-text="关闭" :positive-button-props="{ disabled: probing || !probeResult?.winners.length }" :loading="probing" @positive-click="confirmProbeAdd" @negative-click="resetProbe" @after-leave="resetProbe">
      <div class="form-content">
        <div class="probe-input-row">
          <n-input v-model:value="probeUrl" :disabled="probing" placeholder="粘贴源 API 地址，如 https://caiji.example.com/api.php/provide/vod" @keydown.enter="startProbe" />
          <n-button type="primary" :loading="probing" :disabled="probing" @click="startProbe">开始识别</n-button>
        </div>

        <div v-if="probing || probeResult" class="probe-attempts">
          <span
            v-for="a in probeResult?.attempts ?? []"
            :key="`${a.type}:${a.form ?? ''}`"
            class="probe-chip"
            :class="a.ok ? 'is-ok' : 'is-bad'"
          >{{ typeMeta(a.type).label }}{{ a.form ? '·' + a.form : '' }} {{ a.ok ? `✓ ${a.categoryCount}` : '✗' }}</span>
        </div>

        <template v-if="probeResult?.winners.length">
          <div class="form-field">
            <label class="field-label">识别结果（按分类数排序，可切换）</label>
            <n-select :value="selectedWinner" :options="probeWinnerOptions" @update:value="v => (selectedWinner = v)" />
          </div>
          <div class="form-field">
            <label class="field-label">名称（建议自动生成，可改）</label>
            <n-input v-model:value="probeName" />
          </div>
          <div v-if="probeResult.winners[selectedWinner]?.sample.length" class="probe-samples">
            <span v-for="v in probeResult.winners[selectedWinner]!.sample" :key="v.id" class="probe-sample">{{ v.name }}</span>
          </div>
          <div v-if="probeDup" class="probe-warning">该源已安装为「{{ probeDup.name }}」，再次添加会产生重复条目</div>
        </template>

        <div v-else-if="probeResult && !probeResult.winners.length" class="probe-fail">
          <div class="probe-fail-title">未能识别出 CMS 源，逐类型失败原因：</div>
          <div v-for="line in summarizeProbeFailure(probeResult)" :key="line" class="probe-fail-line">{{ line }}</div>
          <div class="probe-fail-hint">可关闭本窗口改用手动填写表单</div>
        </div>
      </div>
    </n-modal>

    <!-- 本地 drpy/TVBox 脚本弹窗 -->
    <n-modal v-model:show="showTvboxModal" preset="dialog" title="本地 drpy/TVBox 脚本" positive-text="全部添加" negative-text="关闭" :positive-button-props="{ disabled: !tvboxScripts.length }" :loading="tvboxBusy" @positive-click="addAllTvboxScripts" @negative-click="showTvboxModal = false" :closable="false" :close-on-click-outside="false">
      <div class="form-content">
        <div class="tvbox-toolbar">
          <n-button size="small" :loading="tvboxScanning" @click="chooseTvboxDir">
            <n-icon :size="14"><FolderOpenOutline /></n-icon>
            选择目录
          </n-button>
          <span class="tvbox-dir">{{ tvboxDir || '未选择脚本目录' }}</span>
        </div>
        <div class="tvbox-status">
          <span class="status-dot" :class="{ on: tvboxServer.running }"></span>
          <span>{{ tvboxServer.running ? `本地服务运行中 · ${tvboxServer.baseUrl}` : '本地服务未启动（添加脚本时自动启动）' }}</span>
          <n-button v-if="tvboxServer.running" size="tiny" secondary @click="stopTvboxServer">停止服务</n-button>
        </div>
        <div v-if="tvboxScripts.length" class="tvbox-list">
          <div v-for="script in tvboxScripts" :key="script.relativePath" class="tvbox-row">
            <div class="tvbox-name">
              <span class="tvbox-ext" :class="script.ext === '.py' ? 'ext-py' : 'ext-js'">{{ script.ext.replace('.', '') }}</span>
              <div class="tvbox-meta">
                <span class="tvbox-title">{{ script.name }}</span>
                <span class="tvbox-path">{{ script.relativePath }}</span>
              </div>
            </div>
            <n-button size="tiny" secondary :disabled="tvboxBusy" @click="addTvboxScript(script)">添加</n-button>
          </div>
        </div>
        <div v-else class="tvbox-empty">选择目录后会自动扫描 .js / .py 脚本</div>
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
.sources { padding: 24px 28px 32px; }
.sources--embedded { padding: 0; }
/* 内嵌模式操作行（PageHeader 被滤掉后的按钮组宿主） */
.actions-row {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-bottom: 16px;
}
.mt-16 { margin-top: 64px; }

/* === 统计概览（设计稿 Stats Row：mono 值 + 弱化标签，图标 accent 色） === */
.source-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}
.stat-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 14px 18px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 12px;
}
.stat-item--name {
  align-items: flex-start;
}
.stat-value-row {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--accent-secondary);
  min-width: 0;
}
.stat-value {
  font-family: var(--font-mono, monospace);
  font-size: 20px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.1;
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
  font-size: 11.5px;
  color: var(--text-muted);
}

/* === 通道卡片网格（auto-fill：宽窗口自动加列，min 340 保证卡内 foot chips 不挤爆） === */
.card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 12px; }

.data-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  background: var(--bg-surface);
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
.data-card:hover {
  transform: translateY(-3px);
  box-shadow: var(--shadow-lg);
  border-color: var(--border-hover);
}
.data-card.is-current {
  border-color: var(--accent);
  box-shadow: 0 8px 24px color-mix(in oklab, var(--accent) 30%, transparent);
}
.data-card.is-off { opacity: 0.62; }
.data-card.is-off:hover { opacity: 0.85; }

/* 卡片头部（名称 + 类型徽标 + 当前徽标 + toggle） */
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.card-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.card-name {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.type-badge {
  flex-shrink: 0;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  letter-spacing: 0.5px;
}
.card-url {
  padding: 6px 10px;
  border-radius: 8px;
  background: color-mix(in oklab, var(--text-primary) 3%, transparent);
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 源健康行（设计稿 Status Row：状态词按健康度着色 + ms mono 弱化 + 测速 chip） */
.health-line {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.health-dot {
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--text-disabled);
}
.health-dot.healthy { background: var(--success); }
.health-dot.degraded { background: var(--warning); }
.health-dot.unhealthy { background: var(--danger); }
.health-text {
  min-width: 0;
  flex: 1;
  font-size: 11.5px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.health-text.ok { color: var(--success); }
.health-text.warn { color: var(--warning); }
.health-text.bad { color: var(--danger); }
.health-ms {
  flex-shrink: 0;
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  color: var(--text-muted);
}
/* 批次 E：搜索失败自动停用徽标 */
.auto-disabled-badge {
  flex-shrink: 0;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--warning) 40%, transparent);
  background: color-mix(in srgb, var(--warning) 12%, transparent);
  color: var(--warning);
  font-size: 10px;
  white-space: nowrap;
}

/* 卡片分隔线 + 底部：状态点 + 操作 chips */
.card-divider { height: 1px; background: var(--border); }
.card-foot {
  display: flex;
  align-items: center;
  gap: 8px;
}
.status-dot {
  width: 6px; height: 6px;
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
.status-text { font-size: 11.5px; color: var(--text-secondary); }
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

/* === 本地 drpy/TVBox 脚本 === */
.tvbox-toolbar { display: flex; align-items: center; gap: 10px; }
.tvbox-dir { flex: 1; min-width: 0; font-size: 12px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tvbox-status { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--text-muted); }
.tvbox-list { display: flex; flex-direction: column; gap: 8px; max-height: 320px; overflow: auto; }
.tvbox-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 10px; background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-md); }
.tvbox-name { display: flex; align-items: center; gap: 8px; min-width: 0; }
.tvbox-meta { display: flex; flex-direction: column; min-width: 0; }
.tvbox-title { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.tvbox-path { font-size: 11px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tvbox-ext { flex-shrink: 0; font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: var(--radius-xs); }
.ext-js { background: rgba(45,212,191,.14); color: #2dd4bf; }
.ext-py { background: rgba(250,204,21,.14); color: #facc15; }
.tvbox-empty { padding: 18px 0; text-align: center; font-size: 12px; color: var(--text-muted); }
</style>

<style scoped>
/* 贴 URL 智能装源 */
.probe-input-row {
  display: flex;
  gap: 8px;
}
.probe-attempts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}
.probe-chip {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--text-muted);
}
.probe-chip.is-ok {
  color: #34d399;
  border-color: color-mix(in srgb, #34d399 40%, transparent);
  background: color-mix(in srgb, #34d399 10%, transparent);
}
.probe-chip.is-bad {
  color: var(--text-muted);
  opacity: 0.7;
}
.probe-samples {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}
.probe-sample {
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--bg-elevated);
  border-radius: 6px;
  padding: 3px 8px;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.probe-warning {
  margin-top: 8px;
  font-size: 12px;
  color: #f59e0b;
  background: color-mix(in srgb, #f59e0b 10%, transparent);
  border: 1px solid color-mix(in srgb, #f59e0b 35%, transparent);
  border-radius: 8px;
  padding: 6px 10px;
}
.probe-fail {
  margin-top: 10px;
}
.probe-fail-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 6px;
}
.probe-fail-line {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.7;
  word-break: break-all;
}
.probe-fail-hint {
  margin-top: 8px;
  font-size: 11px;
  color: var(--text-secondary);
}
</style>
