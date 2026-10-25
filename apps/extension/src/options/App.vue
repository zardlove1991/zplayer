<script setup lang="ts">
import { h, onMounted, ref } from 'vue'
import { fetchTvboxConfig, mapSiteToSite, parseTvboxConfig } from '@zplayer/shared/tvbox'
import { probeSite } from '@zplayer/shared/video'
import type { Site } from '@zplayer/shared/video'
import {
  loadDesktopSites,
  loadDesktopSyncedAt,
  loadLocalSites,
  mapZplayerJsonSites,
  newManualSiteId,
  parsePastedJson,
  removeSites,
  saveSites,
  subscriptionIdFromJson,
  subscriptionIdFromUrl,
  toggleSite,
  upsertSites,
  validateManualSiteInput,
} from '../shared/sites'
import { installExtensionHttp } from '../shared/http'
import type { BackgroundResponse } from '../shared/messages'
import { naiveTheme, naiveThemeOverrides } from '../theme'
import {
  NAlert,
  NButton,
  NCard,
  NConfigProvider,
  NDataTable,
  NInput,
  NSelect,
  NSwitch,
  NTag,
  dateZhCN,
  zhCN,
} from 'naive-ui'
import type { DataTableColumns } from 'naive-ui'
import { AddOutline, CodeSlashOutline, DownloadOutline, SearchOutline, SyncOutline, TvOutline } from '@vicons/ionicons5'

// options 页自己也要注入 http：fetchTvboxConfig/probeSite 都走 useHttpClient
installExtensionHttp()

const SITE_TYPES: { value: Site['type'], label: string }[] = [
  { value: 't1', label: 't1 · JSON 采集（最常见）' },
  { value: 't0', label: 't0 · XML 采集' },
  { value: 't3-appys-v2', label: 't3 · AppYsV2' },
  { value: 't3-alist', label: 't3 · Alist' },
  { value: 't4-catvod', label: 't4 · CatVod' },
  { value: 't4-drpys', label: 't4 · drpy（需桌面端网关，暂不可用）' },
  { value: 't4-drpyjs0', label: 't4 · drpyJS0' },
  { value: 'bilibili', label: 'bilibili' },
  { value: 'emby', label: 'emby' },
]

const typeOptions = SITE_TYPES.map(t => ({ label: t.label, value: t.value }))

// 编辑面只装本地层（F1）：persist 永远只写 zplayer:sites——绝不把合并列表写回本地层，
// 否则桌面层被本地副本遮蔽、桌面端删掉的源在插件里永远清不掉。
const sites = ref<Site[]>([])
const loading = ref(true)
// 桌面层只读展示（由「同步桌面源」整层替换管理，本页不提供编辑面）
const desktopSites = ref<Site[]>([])
const desktopSyncedAt = ref(0)

onMounted(async () => {
  const [local, desktop, syncedAt] = await Promise.all([loadLocalSites(), loadDesktopSites(), loadDesktopSyncedAt()])
  sites.value = local
  desktopSites.value = desktop
  desktopSyncedAt.value = syncedAt
  loading.value = false
})

// ---------- 手动加源 ----------
const form = ref({ name: '', url: '', type: 't1' as Site['type'], ext: undefined as Site['ext'] })
const formError = ref<string | null>(null)
const probing = ref(false)
const probeNote = ref('')

async function addSite() {
  formError.value = validateManualSiteInput(form.value)
  if (formError.value) return
  // 同 URL 同类型查重（对齐桌面端 findExistingSite 语义，只对本地层）
  const dup = sites.value.find(x => x.url.trim() === form.value.url.trim() && x.type === form.value.type)
  if (dup) {
    formError.value = `已存在同地址同类型的源：${dup.name}`
    return
  }
  const site: Site = {
    id: newManualSiteId(),
    name: form.value.name.trim(),
    url: form.value.url.trim(),
    type: form.value.type,
    enabled: true,
    updatedAt: Date.now(),
    ...(form.value.ext !== undefined ? { ext: form.value.ext } : {}),
  }
  sites.value = await persist(upsertSites(sites.value, [site]))
  form.value = { name: '', url: '', type: 't1', ext: undefined }
  probeNote.value = ''
}

/**
 * 探测定型：probeSite 的 winner 自带 type/ext（alist/appys-v2 的 api 就藏在 ext——
 * 丢掉 ext = 探测通过但保存即废源，见 site-probe.ts ProbeWinner 注释），成功后自动回填表单。
 */
async function probe() {
  const url = form.value.url.trim()
  if (!/^https?:\/\//i.test(url)) {
    probeNote.value = '先填 http(s) API 地址再探测'
    return
  }
  probing.value = true
  probeNote.value = '探测中…'
  try {
    const result = await probeSite(url)
    const winner = result.winners[0]
    if (!winner) {
      probeNote.value = `✗ 未识别出可用分类（${result.attempts.length} 次尝试 / ${result.elapsedMs}ms）`
      return
    }
    form.value.type = winner.type as Site['type']
    form.value.ext = winner.ext
    probeNote.value = `✓ 定型 ${winner.type} · ${winner.categories.length} 个分类 · ${result.elapsedMs}ms（已回填）`
  }
  catch (err) {
    probeNote.value = `✗ ${err instanceof Error ? err.message : String(err)}`
  }
  finally {
    probing.value = false
  }
}

// ---------- 配置文本导入（TVBox 订阅 URL 与 JSON 粘贴共用管线） ----------
/**
 * 单仓配置文本 → mapSiteToSite 逐条映射 → upsert。
 * drpy 网关插件侧没有 → 该类源跳过并标注；重复导入幂等（id 由 subId+key 锚定）。
 */
async function importConfigText(text: string, subId: string, baseUrl: string): Promise<string> {
  let parsed: ReturnType<typeof parseTvboxConfig>
  try {
    parsed = parseTvboxConfig(text, baseUrl)
  }
  catch (err) {
    return `✗ ${err instanceof Error ? err.message : String(err)}`
  }
  if (parsed.kind === 'multi') {
    return '多仓配置暂不支持：请打开仓库内的单仓地址直接导入'
  }
  const mapped: Site[] = []
  const skipped: { name: string, reason: string }[] = []
  for (const raw of parsed.sites) {
    const r = mapSiteToSite(raw, subId, baseUrl, '') // drpy 网关插件侧没有 → 该类源跳过并标注
    if (r.ok) mapped.push(r.site)
    else skipped.push({ name: r.name, reason: r.reason })
  }
  if (!mapped.length) {
    return `0 个可用源（${skipped.length} 个被跳过）。常见原因：drpy 引擎源需桌面端网关、type 4/csp_ 不支持${skipped.length ? `。示例：${skipped.slice(0, 3).map(s => `${s.name}（${s.reason}）`).join('、')}` : ''}`
  }
  const before = sites.value.length
  sites.value = await persist(upsertSites(sites.value, mapped))
  const added = sites.value.length - before
  return `✓ 导入 ${mapped.length} 个源（新增 ${added}）· 跳过 ${skipped.length} 个${skipped.length ? `：${skipped.slice(0, 3).map(s => `${s.name}（${s.reason}）`).join('、')}${skipped.length > 3 ? ' 等' : ''}` : ''}。重复导入同一订阅幂等。`
}

// ---------- TVBox 订阅导入 ----------
const tvboxUrl = ref('')
const importing = ref(false)
const importSummary = ref('')

async function importTvbox() {
  const url = tvboxUrl.value.trim()
  if (!/^https?:\/\//i.test(url)) {
    importSummary.value = '订阅地址必须是 http(s):// 开头'
    return
  }
  importing.value = true
  importSummary.value = '拉取配置中…'
  try {
    const text = await fetchTvboxConfig(url)
    importSummary.value = await importConfigText(text, subscriptionIdFromUrl(url), url)
    if (importSummary.value.startsWith('✓')) tvboxUrl.value = ''
  }
  catch (err) {
    importSummary.value = `✗ ${err instanceof Error ? err.message : String(err)}`
  }
  finally {
    importing.value = false
  }
}

// ---------- JSON 配置导入（粘贴） ----------
const jsonText = ref('')
const jsonImporting = ref(false)
const jsonSummary = ref('')

async function importJson() {
  const raw = jsonText.value.trim()
  if (!raw) {
    jsonSummary.value = '先粘贴 JSON 配置文本'
    return
  }
  jsonImporting.value = true
  jsonSummary.value = '解析中…'
  try {
    const pasted = parsePastedJson(raw)
    if (pasted.kind === 'error') {
      jsonSummary.value = `✗ ${pasted.reason}`
      return
    }
    if (pasted.kind === 'zplayer') {
      const { sites: mapped, skipped } = mapZplayerJsonSites(pasted.sites, subscriptionIdFromJson(raw))
      if (!mapped.length) {
        jsonSummary.value = `✗ 0 个可用源（${skipped.length} 个被跳过）：${skipped.slice(0, 3).map(s => `${s.name}（${s.reason}）`).join('、')}`
        return
      }
      const before = sites.value.length
      sites.value = await persist(upsertSites(sites.value, mapped))
      const added = sites.value.length - before
      jsonSummary.value = `✓ 导入 ${mapped.length} 个源（新增 ${added}）· 跳过 ${skipped.length} 个${skipped.length ? `：${skipped.slice(0, 3).map(s => `${s.name}（${s.reason}）`).join('、')}${skipped.length > 3 ? ' 等' : ''}` : ''}。重复导入幂等。`
      jsonText.value = ''
      return
    }
    // tvbox 形状：订阅 id 用内容哈希（同内容幂等，不同内容不撞 id）；无 baseUrl，相对路径 api 由映射器逐条跳过
    jsonSummary.value = await importConfigText(pasted.text, subscriptionIdFromJson(raw), '')
    if (jsonSummary.value.startsWith('✓')) jsonText.value = ''
  }
  finally {
    jsonImporting.value = false
  }
}

// 文件导入 = 读文本进 jsonText 走同一条 importJson 管线（剪贴板通道的第二形态）
async function onPickJsonFile(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0]
  if (!file) return
  try {
    jsonText.value = await file.text()
    await importJson()
  }
  catch (err) {
    jsonSummary.value = `✗ 读取文件失败：${err instanceof Error ? err.message : String(err)}`
  }
  finally {
    ;(ev.target as HTMLInputElement).value = '' // 同名文件可重复选
  }
}

// ---------- 桌面端同步（options 入口；与接管覆盖层空态共用同一条 SW 消息，单实现双入口） ----------
const desktopSyncing = ref(false)
const syncSummary = ref('')

function fmtSyncedAt(ts: number): string {
  if (!ts) return '从未同步'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function syncDesktop() {
  if (desktopSyncing.value) return
  desktopSyncing.value = true
  syncSummary.value = '探测桌面端中…（127.0.0.1，需桌面端在本机运行）'
  try {
    const resp = (await chrome.runtime.sendMessage({ type: 'sync-desktop-sites' })) as BackgroundResponse | undefined
    if (!resp?.ok || !('kind' in resp) || resp.kind !== 'sync-desktop-sites') {
      syncSummary.value = `✗ ${resp && resp.ok === false ? resp.error : '响应异常'}`
      return
    }
    desktopSites.value = await loadDesktopSites()
    desktopSyncedAt.value = resp.syncedAt
    syncSummary.value = resp.count
      ? `✓ 已同步 ${resp.count} 个源${resp.skipped.length ? ` · 跳过 ${resp.skipped.length} 个（如：${resp.skipped[0].name}——${resp.skipped[0].reason}）` : ''}。drpy 类源需桌面端运行中。`
      : `桌面端没有可同步的源${resp.skipped.length ? `（跳过 ${resp.skipped.length} 个，如：${resp.skipped[0].name}——${resp.skipped[0].reason}）` : ''}`
  }
  catch (err) {
    syncSummary.value = `✗ ${err instanceof Error ? err.message : String(err)}`
  }
  finally {
    desktopSyncing.value = false
  }
}

// summary 按 ✓/✗ 前缀映射为 NAlert 语气（沿用既有前缀约定）
function alertType(s: string): 'success' | 'error' | 'info' {
  return s.startsWith('✓') ? 'success' : s.startsWith('✗') ? 'error' : 'info'
}

// ---------- 源列表 ----------
async function onToggle(site: Site, enabled: boolean) {
  sites.value = await persist(toggleSite(sites.value, site.id, enabled))
}

async function onRemove(site: Site) {
  sites.value = await persist(removeSites(sites.value, [site.id]))
}

async function persist(next: Site[]): Promise<Site[]> {
  await saveSites(next)
  return next
}

const localColumns: DataTableColumns<Site> = [
  {
    title: '启用',
    key: 'enabled',
    width: 70,
    render: row => h(NSwitch, {
      size: 'small',
      value: row.enabled !== false,
      'onUpdate:value': (v: boolean) => onToggle(row, v),
    }),
  },
  { title: '名称', key: 'name', minWidth: 120, ellipsis: { tooltip: true }, className: 'cell-strong' },
  { title: '类型', key: 'type', width: 110, render: row => h(NTag, { size: 'small', bordered: false }, { default: () => row.type }) },
  { title: '地址', key: 'url', minWidth: 200, ellipsis: { tooltip: true }, render: row => h('span', { class: 'mono url-text' }, row.url) },
  {
    title: '',
    key: 'act',
    width: 76,
    align: 'right',
    render: row => h(NButton, { size: 'tiny', quaternary: true, type: 'error', onClick: () => onRemove(row) }, { default: () => '删除' }),
  },
]

const desktopColumns: DataTableColumns<Site> = [
  { title: '名称', key: 'name', minWidth: 120, ellipsis: { tooltip: true } },
  { title: '类型', key: 'type', width: 110, render: row => h(NTag, { size: 'small', bordered: false }, { default: () => row.type }) },
  { title: '地址', key: 'url', minWidth: 200, ellipsis: { tooltip: true }, render: row => h('span', { class: 'mono url-text' }, row.url) },
]

// ---------- 设置开关（批3：浮条显隐 / 广告过滤） ----------
const pillEnabled = ref(true)
const adStripEnabled = ref(true)

onMounted(async () => {
  const got = await chrome.storage.local.get(['zplayer:pill-enabled', 'zplayer:ad-strip'])
  if (typeof got?.['zplayer:pill-enabled'] === 'boolean') pillEnabled.value = got['zplayer:pill-enabled']
  if (typeof got?.['zplayer:ad-strip'] === 'boolean') adStripEnabled.value = got['zplayer:ad-strip']
})

async function onTogglePill(enabled: boolean) {
  pillEnabled.value = enabled
  await chrome.storage.local.set({ 'zplayer:pill-enabled': enabled })
}

async function onToggleAdStrip(enabled: boolean) {
  adStripEnabled.value = enabled
  await chrome.storage.local.set({ 'zplayer:ad-strip': enabled })
}
</script>

<template>
  <n-config-provider :theme="naiveTheme" :theme-overrides="naiveThemeOverrides" :locale="zhCN" :date-locale="dateZhCN">
    <div class="page">
      <div class="atmo" aria-hidden="true"></div>

      <header class="masthead">
        <div class="brand-row">
          <svg class="wave" viewBox="0 0 44 12" aria-hidden="true">
            <polyline points="0,6 6,6 9,1 13,11 17,3 21,9 25,6 30,6 33,2 37,10 41,6 44,6" />
          </svg>
          <span class="brand">zplayer 接管助手</span>
        </div>
        <h1>源管理</h1>
        <p class="lede">插件不带任何内置源。装了 zplayer 桌面端就点「从桌面端同步」一键拉取；否则手动添加 CMS API，或粘贴 TVBox 订阅链接批量导入。</p>
        <div class="meters">
          <span class="meter"><i class="led" :class="{ on: sites.length > 0 }"></i>本地源 <b>{{ sites.length }}</b></span>
          <span class="meter"><i class="led" :class="{ on: desktopSites.length > 0 }"></i>桌面源 <b>{{ desktopSites.length }}</b></span>
        </div>
      </header>

      <n-card title="从桌面端同步" class="mod">
        <p class="hint">本机运行 zplayer 桌面端时点下方按钮一键拉取源列表（桌面端「设置 → 浏览器插件」可看通道状态）。同步不成功时改用剪贴板：桌面端「设置 → 浏览器插件 → 复制源清单」，然后到「JSON 配置导入」粘贴。仅在桌面端启用的源会同步；Emby 源带本机凭据不同步。drpy 类源需桌面端保持运行。</p>
        <div class="row">
          <n-button type="primary" :loading="desktopSyncing" @click="syncDesktop">
            <template #icon><n-icon><SyncOutline /></n-icon></template>
            同步桌面源
          </n-button>
          <span v-if="desktopSites.length || desktopSyncedAt" class="readout">已同步 {{ desktopSites.length }} 个 · {{ fmtSyncedAt(desktopSyncedAt) }}</span>
        </div>
        <n-alert v-if="syncSummary" :type="alertType(syncSummary)" :show-icon="false" class="note">{{ syncSummary }}</n-alert>
      </n-card>

      <n-card title="手动添加" class="mod">
        <div class="row">
          <n-input v-model:value="form.name" placeholder="源名称（如：量子资源）" style="width: 200px" />
          <n-input v-model:value="form.url" placeholder="CMS API 地址 http(s)://" class="grow mono" />
          <n-select v-model:value="form.type" :options="typeOptions" style="width: 240px" />
          <n-button :loading="probing" @click="probe">探测定型</n-button>
          <n-button type="primary" @click="addSite">
            <template #icon><n-icon><AddOutline /></n-icon></template>
            添加
          </n-button>
        </div>
        <n-alert v-if="probeNote" :type="alertType(probeNote)" :show-icon="false" class="note">{{ probeNote }}</n-alert>
        <n-alert v-if="formError" type="error" :show-icon="false" class="note">{{ formError }}</n-alert>
      </n-card>

      <n-card title="TVBox 订阅导入" class="mod">
        <div class="row">
          <n-input v-model:value="tvboxUrl" placeholder="订阅 URL http(s)://" class="grow mono" />
          <n-button type="primary" :loading="importing" @click="importTvbox">
            <template #icon><n-icon><TvOutline /></n-icon></template>
            导入
          </n-button>
        </div>
        <n-alert v-if="importSummary" :type="alertType(importSummary)" :show-icon="false" class="note">{{ importSummary }}</n-alert>
      </n-card>

      <n-card title="JSON 配置导入" class="mod">
        <p class="hint">直接粘贴配置文本，两种格式通吃：TVBox 单仓配置（{"sites":[…]}/多仓 urls）、zplayer 源数组（[{"name","url","type"}]）。内容哈希锚定 id，同内容重复导入幂等。</p>
        <n-input v-model:value="jsonText" type="textarea" :rows="5" class="mono json-box" placeholder='{"sites":[{"key":"量子","name":"量子资源","type":1,"api":"https://cj.lziapi.com/vod"}]}  或  [{"name":"量子资源","url":"https://cj.lziapi.com/vod","type":"t1"}]' />
        <div class="row">
          <n-button type="primary" :loading="jsonImporting" @click="importJson">
            <template #icon><n-icon><CodeSlashOutline /></n-icon></template>
            导入 JSON
          </n-button>
          <label class="file-btn">
            <input type="file" accept=".json,application/json,text/plain" @change="onPickJsonFile" />
            <n-button size="small" quaternary>
              <template #icon><n-icon><DownloadOutline /></n-icon></template>
              选择文件
            </n-button>
          </label>
        </div>
        <n-alert v-if="jsonSummary" :type="alertType(jsonSummary)" :show-icon="false" class="note">{{ jsonSummary }}</n-alert>
      </n-card>

      <n-card class="mod">
        <template #header>
          <span>源列表</span>
          <span v-if="desktopSites.length" class="readout head-readout">另有桌面同步 {{ desktopSites.length }} 个</span>
        </template>
        <p v-if="loading" class="hint">加载中…</p>
        <n-empty v-else-if="!sites.length && !desktopSites.length" description="还没有源。上面任选一种方式添加，或从桌面端同步。" class="py-6" />
        <n-data-table v-if="sites.length" :columns="localColumns" :data="sites" :row-key="(r: Site) => r.id" size="small" :loading="loading" />
        <template v-if="desktopSites.length">
          <p class="sub-head"><n-tag size="small" :bordered="false" type="info">桌面</n-tag>桌面端同步的源（{{ desktopSites.length }}）</p>
          <p class="hint">由「同步桌面源」整层管理：桌面端删除后重新同步即消失，这里不提供编辑。与上面手动加的源同名同 id 时以手动为准。</p>
          <n-data-table :columns="desktopColumns" :data="desktopSites" :row-key="(r: Site) => r.id" size="small" />
        </template>
      </n-card>

      <n-card title="设置" class="mod">
        <div class="toggles">
          <div class="toggle-row">
            <n-switch size="small" :value="pillEnabled" @update:value="onTogglePill" />
            <span class="toggle-label">剧集页显示接管浮条<em>关闭后仍可从插件弹窗接管</em></span>
          </div>
          <div class="toggle-row">
            <n-switch size="small" :value="adStripEnabled" @update:value="onToggleAdStrip" />
            <span class="toggle-label">m3u8 广告过滤<em>ffzy/feifei 等广告 CDN 时长签名剥离</em></span>
          </div>
        </div>
      </n-card>
    </div>
  </n-config-provider>
</template>

<style scoped>
/* 品牌头部与氛围层保留手写（识别面），控件全部交给 Naive UI 主题 */
.page { position: relative; max-width: 880px; margin: 0 auto; padding: 34px 22px 64px; min-height: 100vh;
  color: #dde7f0; font: 14px/1.65 system-ui, 'Segoe UI', 'Microsoft YaHei UI', sans-serif; }
.mono { font-family: 'Cascadia Mono', 'Cascadia Code', Consolas, 'Courier New', monospace; }

.atmo { position: fixed; inset: 0; pointer-events: none; z-index: 0;
  background: radial-gradient(720px 300px at 50% -80px, rgba(86, 212, 255, .06), transparent 70%); }
.masthead, .mod { position: relative; z-index: 1; }

.masthead { margin-bottom: 30px; }
.brand-row { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
.wave { width: 40px; height: 11px; stroke: #56d4ff; stroke-width: 1.5; fill: none; opacity: .85; }
.brand { font-family: 'Cascadia Mono', Consolas, monospace; font-size: 11px; font-weight: 600;
  letter-spacing: .2em; color: #6b7f94; }
.masthead h1 { font-size: 30px; font-weight: 800; letter-spacing: -.02em; margin: 0 0 8px; color: #eef4f9; }
.lede { color: #8fa1b3; font-size: 13px; max-width: 620px; margin: 0 0 16px; }
.meters { display: flex; gap: 10px; }
.meter { display: inline-flex; align-items: center; gap: 7px; font-size: 11px; letter-spacing: .06em;
  color: #8fa1b3; border: 1px solid #1b2836; border-radius: 4px; padding: 5px 12px;
  background: rgba(12, 19, 27, .7); }
.meter b { font-family: 'Cascadia Mono', Consolas, monospace; color: #dde7f0; font-size: 12px; }

.led { width: 7px; height: 7px; border-radius: 50%; background: #2a3644; flex: none; }
.led.on { background: #3ddc84; }

.mod { margin-bottom: 14px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.grow { flex: 1; }

.hint { color: #8fa1b3; font-size: 12.5px; line-height: 1.75; margin: 0 0 12px; }
.readout { font-family: 'Cascadia Mono', Consolas, monospace; font-size: 11px; color: #6b7f94; }
.head-readout { margin-left: 10px; }
.sub-head { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 700; margin: 20px 0 6px; }

.note { margin-top: 12px; font-size: 12.5px; white-space: pre-wrap; }
.url-text { font-family: 'Cascadia Mono', Consolas, monospace; font-size: 11.5px; color: #8fa1b3; }
:deep(.cell-strong) { font-weight: 600; }

.json-box { margin-bottom: 10px; }
.file-btn { position: relative; display: inline-flex; overflow: hidden; }
.file-btn input[type='file'] { position: absolute; inset: 0; opacity: 0; cursor: pointer; }

.toggles { display: flex; flex-direction: column; gap: 14px; }
.toggle-row { display: flex; align-items: center; gap: 12px; }
.toggle-label { font-size: 13px; display: flex; flex-direction: column; gap: 1px; }
.toggle-label em { font-style: normal; font-size: 11px; color: #6b7f94; }
</style>
