<script setup lang="ts">
import { onMounted, ref } from 'vue'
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
  // 同 URL 同类型查重（对齐桌面端 findExistingSite 语义）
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

// summary 文案按 ✓/✗ 前缀自动着色（沿用既有前缀约定）
function noteClass(s: string): string {
  return s.startsWith('✓') ? 'ok' : s.startsWith('✗') ? 'err' : ''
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

    <section class="mod">
      <div class="mod-head"><h2>从桌面端同步</h2></div>
      <p class="hint">本机运行 zplayer 桌面端时点下方按钮一键拉取源列表（桌面端「设置 → 浏览器插件」可看通道状态）。同步不成功时改用剪贴板：桌面端「设置 → 浏览器插件 → 复制源清单」，然后到「JSON 配置导入」粘贴。仅在桌面端启用的源会同步；Emby 源带本机凭据不同步。drpy 类源需桌面端保持运行。</p>
      <div class="row">
        <button type="button" class="btn primary" :disabled="desktopSyncing" @click="syncDesktop">
          <i v-if="desktopSyncing" class="spin" aria-hidden="true"></i>{{ desktopSyncing ? '同步中…' : '⟳ 同步桌面源' }}
        </button>
        <span v-if="desktopSites.length || desktopSyncedAt" class="readout">已同步 {{ desktopSites.length }} · {{ fmtSyncedAt(desktopSyncedAt) }}</span>
      </div>
      <p v-if="syncSummary" class="note" :class="noteClass(syncSummary)">{{ syncSummary }}</p>
    </section>

    <section class="mod">
      <div class="mod-head"><h2>手动添加</h2></div>
      <form class="row" @submit.prevent="addSite">
        <input v-model="form.name" placeholder="源名称（如：量子资源）" />
        <input v-model="form.url" placeholder="CMS API 地址 http(s)://" class="grow mono" />
        <select v-model="form.type">
          <option v-for="t in SITE_TYPES" :key="t.value" :value="t.value">{{ t.label }}</option>
        </select>
        <button type="button" class="btn" :disabled="probing" @click="probe">{{ probing ? '探测中…' : '探测定型' }}</button>
        <button type="submit" class="btn primary">添加</button>
      </form>
      <p v-if="probeNote" class="note" :class="noteClass(probeNote)">{{ probeNote }}</p>
      <p v-if="formError" class="note err">{{ formError }}</p>
    </section>

    <section class="mod">
      <div class="mod-head"><h2>TVBox 订阅导入</h2></div>
      <form class="row" @submit.prevent="importTvbox">
        <input v-model="tvboxUrl" placeholder="订阅 URL http(s)://" class="grow mono" />
        <button type="submit" class="btn primary" :disabled="importing">{{ importing ? '导入中…' : '导入' }}</button>
      </form>
      <p v-if="importSummary" class="note" :class="noteClass(importSummary)">{{ importSummary }}</p>
    </section>

    <section class="mod">
      <div class="mod-head"><h2>JSON 配置导入</h2></div>
      <p class="hint">直接粘贴配置文本，两种格式通吃：TVBox 单仓配置（{"sites":[…]}/多仓 urls）、zplayer 源数组（[{"name","url","type"}]）。内容哈希锚定 id，同内容重复导入幂等。</p>
      <textarea v-model="jsonText" class="json-box mono" rows="5" placeholder='{"sites":[{"key":"量子","name":"量子资源","type":1,"api":"https://cj.lziapi.com/vod"}]}  或  [{"name":"量子资源","url":"https://cj.lziapi.com/vod","type":"t1"}]'></textarea>
      <div class="row">
        <button type="button" class="btn primary" :disabled="jsonImporting" @click="importJson">{{ jsonImporting ? '导入中…' : '导入 JSON' }}</button>
        <input type="file" accept=".json,application/json,text/plain" class="file-input" @change="onPickJsonFile" />
      </div>
      <p v-if="jsonSummary" class="note" :class="noteClass(jsonSummary)">{{ jsonSummary }}</p>
    </section>

    <section class="mod">
      <div class="mod-head">
        <h2>源列表</h2>
        <span v-if="desktopSites.length" class="readout">另有桌面同步 {{ desktopSites.length }}</span>
      </div>
      <p v-if="loading" class="hint">加载中…</p>
      <div v-else-if="!sites.length && !desktopSites.length" class="empty">
        <svg class="wave big" viewBox="0 0 44 12" aria-hidden="true"><polyline points="0,6 6,6 9,1 13,11 17,3 21,9 25,6 30,6 33,2 37,10 41,6 44,6" /></svg>
        <p>还没有源。上面任选一种方式添加，或从桌面端同步。</p>
      </div>
      <div v-if="sites.length" class="strip-table">
        <table>
          <thead>
            <tr><th class="col-chk"></th><th class="col-idx">#</th><th>名称</th><th class="col-type">类型</th><th>地址</th><th class="col-act"></th></tr>
          </thead>
          <tbody>
            <tr v-for="(site, i) in sites" :key="site.id" :class="{ off: site.enabled === false }">
              <td class="col-chk"><input class="chk" :checked="site.enabled !== false" type="checkbox" @change="onToggle(site, ($event.target as HTMLInputElement).checked)" /></td>
              <td class="col-idx mono">{{ String(i + 1).padStart(2, '0') }}</td>
              <td class="cell-name">{{ site.name }}</td>
              <td class="col-type"><code>{{ site.type }}</code></td>
              <td class="url mono" :title="site.url">{{ site.url }}</td>
              <td class="col-act"><button class="btn danger" @click="onRemove(site)">删除</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <template v-if="desktopSites.length">
        <div class="sub-head"><span class="badge">桌面</span>桌面端同步的源（{{ desktopSites.length }}）</div>
        <p class="hint">由「同步桌面源」整层管理：桌面端删除后重新同步即消失，这里不提供编辑。与上面手动加的源同名同 id 时以手动为准。</p>
        <div class="strip-table">
          <table>
            <thead>
              <tr><th class="col-idx">#</th><th>名称</th><th class="col-type">类型</th><th>地址</th></tr>
            </thead>
            <tbody>
              <tr v-for="(site, i) in desktopSites" :key="site.id" class="row-desktop">
                <td class="col-idx mono">{{ String(i + 1).padStart(2, '0') }}</td>
                <td class="cell-name">{{ site.name }}</td>
                <td class="col-type"><code>{{ site.type }}</code></td>
                <td class="url mono" :title="site.url">{{ site.url }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </section>

    <section class="mod">
      <div class="mod-head"><h2>设置</h2></div>
      <div class="toggles">
        <label class="switch-row">
          <input class="switch" :checked="pillEnabled" type="checkbox" @change="onTogglePill(($event.target as HTMLInputElement).checked)" />
          <span class="switch-label">剧集页显示接管浮条<em>关闭后仍可从插件弹窗接管</em></span>
        </label>
        <label class="switch-row">
          <input class="switch" :checked="adStripEnabled" type="checkbox" @change="onToggleAdStrip(($event.target as HTMLInputElement).checked)" />
          <span class="switch-label">m3u8 广告过滤<em>ffzy/feifei 等广告 CDN 时长签名剥离</em></span>
        </label>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* ===== 午夜调谐台（midnight tuner deck）=====
   墨蓝黑底 / 荧光青磷光强调 / 视finder 四角括号 / 模块编号 / 等宽读数。
   不引外部字体（国内网络+离线）：字符感来自 Cascadia/Consolas 等宽、微标签字距、色彩纪律。 */
.page {
  --ink0: #070b10; --ink1: #0c131b; --ink2: #111a24; --well: #0a1017;
  --line: #1b2836; --line2: #24344a;
  --fg: #dde7f0; --fg-dim: #8fa1b3; --fg-faint: #6b7f94;
  --cyan: #56d4ff; --cyan-ink: #0e7ec2; --amber: #ffb454; --green: #3ddc84; --red: #ff6b6b;
  position: relative; max-width: 880px; margin: 0 auto; padding: 34px 22px 64px;
  color: var(--fg); background: var(--ink0); min-height: 100vh;
  font: 14px/1.65 system-ui, 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  color-scheme: dark;
}
.mono { font-family: 'Cascadia Mono', 'Cascadia Code', Consolas, 'Courier New', monospace; }

/* 氛围层：顶部一束极淡青光，替代死黑底色（无扫描线、无辉光） */
.atmo { position: fixed; inset: 0; pointer-events: none; z-index: 0;
  background: radial-gradient(720px 300px at 50% -80px, rgba(86, 212, 255, .06), transparent 70%);
}
.masthead, .mod { position: relative; z-index: 1; }

/* ===== 头部：品牌行 + 大标题 + 仪表 ===== */
.masthead { margin-bottom: 30px; }
.brand-row { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
.wave { width: 40px; height: 11px; stroke: var(--cyan); stroke-width: 1.5; fill: none; opacity: .85; }
.wave.big { width: 88px; height: 24px; }
.brand { font-family: 'Cascadia Mono', Consolas, monospace; font-size: 11px; font-weight: 600;
  letter-spacing: .2em; color: #6b7f94; }
.masthead h1 { font-size: 30px; font-weight: 800; letter-spacing: -.02em; margin: 0 0 8px; color: #eef4f9; }
.lede { color: var(--fg-dim); font-size: 13px; max-width: 620px; margin: 0 0 16px; }
.meters { display: flex; gap: 10px; }
.meter { display: inline-flex; align-items: center; gap: 7px; font-size: 11px; letter-spacing: .06em;
  color: var(--fg-dim); border: 1px solid var(--line); border-radius: 4px; padding: 5px 12px;
  background: rgba(12, 19, 27, .7); }
.meter b { font-family: 'Cascadia Mono', Consolas, monospace; color: var(--fg); font-size: 12px; }

/* LED：语义状态点（有源/无源），实色无辉光 */
.led { width: 7px; height: 7px; border-radius: 50%; background: #2a3644; flex: none; }
.led.on { background: var(--green); }

/* ===== 模块卡：发丝描边 + 入场逐级浮现（reduced-motion 降级见文件尾） ===== */
.mod { background-color: #0d141d; border: 1px solid var(--line); border-radius: 4px;
  padding: 20px 22px; margin-bottom: 14px;
  animation: rise .45s cubic-bezier(.2, .7, .3, 1) both; }
.mod:nth-of-type(1) { animation-delay: .03s; }
.mod:nth-of-type(2) { animation-delay: .09s; }
.mod:nth-of-type(3) { animation-delay: .15s; }
.mod:nth-of-type(4) { animation-delay: .21s; }
.mod:nth-of-type(5) { animation-delay: .27s; }
.mod:nth-of-type(6) { animation-delay: .33s; }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } }

.mod-head { display: flex; align-items: baseline; gap: 10px; margin-bottom: 12px; }
.mod-head h2 { font-size: 14.5px; font-weight: 700; letter-spacing: .04em; margin: 0; color: var(--fg); }
.mod-head .readout, .readout { margin-left: auto; font-family: 'Cascadia Mono', Consolas, monospace;
  font-size: 11px; color: #6b7f94; }
.row .readout { margin-left: 2px; align-self: center; }

.hint { color: var(--fg-dim); font-size: 12.5px; line-height: 1.75; margin: 0 0 12px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; }
.row input, .row select { min-width: 0; }
.grow { flex: 1; }

input, select, textarea {
  background: var(--well); color: var(--fg); border: 1px solid var(--line); border-radius: 4px;
  padding: 9px 12px; font: inherit; outline: none; transition: border-color .15s, box-shadow .15s; }
input:focus, select:focus, textarea:focus { border-color: var(--cyan); box-shadow: 0 0 0 3px rgba(86, 212, 255, .1); }
input::placeholder, textarea::placeholder { color: #6b7f94; }
select { cursor: pointer; }

/* 按钮：青色实底主按钮 / 线框次级 / 幽灵红危险；:active 物理下压 */
.btn { all: unset; box-sizing: border-box; cursor: pointer; padding: 8px 16px; border-radius: 4px;
  background: var(--ink2); border: 1px solid var(--line2); color: var(--fg);
  font-size: 12.5px; font-weight: 600; letter-spacing: .03em; transition: all .15s;
  display: inline-flex; align-items: center; gap: 7px; }
.btn:hover:not(:disabled) { border-color: var(--cyan); color: var(--cyan); }
.btn:active:not(:disabled) { transform: translateY(1px); }
.btn:disabled { opacity: .5; cursor: default; }
.btn.primary { background-color: var(--cyan-ink); border-color: transparent; color: #fff;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .14); }
.btn.primary:hover:not(:disabled) { color: #fff; background-color: #1494d6; }
.btn.danger { background: transparent; border-color: transparent; color: var(--red); padding: 4px 10px; }
.btn.danger:hover { border-color: rgba(255, 107, 107, .4); background: rgba(255, 107, 107, .08); }
.spin { width: 11px; height: 11px; border: 2px solid rgba(255, 255, 255, .35); border-top-color: #fff;
  border-radius: 50%; animation: rot .7s linear infinite; }
@keyframes rot { to { transform: rotate(360deg) } }

.json-box { width: 100%; box-sizing: border-box; font-size: 12px; line-height: 1.7;
  padding: 11px; border-radius: 4px; resize: vertical; margin-bottom: 10px; }
.file-input { font-size: 12px; color: var(--fg-faint); max-width: 240px; }

.note { color: var(--fg-dim); margin: 12px 0 0; font-size: 12.5px; white-space: pre-wrap;
  border-left: 2px solid var(--line2); padding-left: 10px; }
.note.ok { color: var(--green); border-left-color: var(--green); }
.note.err { color: var(--red); border-left-color: var(--red); }

/* ===== 频道条列表：编号 / 类型芯片 / 等宽地址，行悬浮左缘亮条 ===== */
.strip-table { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th { text-align: left; padding: 6px 10px; font-size: 10px; font-weight: 600; color: var(--fg-faint);
  letter-spacing: .14em; border-bottom: 1px solid var(--line); white-space: nowrap; }
td { padding: 10px; border-bottom: 1px solid rgba(27, 40, 54, .5); font-size: 13px; vertical-align: middle; }
tbody tr { transition: background .12s, box-shadow .12s; }
tbody tr:hover { background: rgba(86, 212, 255, .045); box-shadow: inset 2px 0 0 var(--cyan); }
tbody tr:last-child td { border-bottom: none; }
tr.off .cell-name, tr.off .url { opacity: .45; }
.col-chk { width: 34px; }
.col-idx { width: 34px; }
.col-type { width: 92px; }
.col-act { width: 56px; text-align: right; }
.cell-name { font-weight: 600; white-space: nowrap; }
td.url { max-width: 330px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--fg-dim); font-size: 11.5px; }
code { background: rgba(86, 212, 255, .1); color: var(--cyan); border-radius: 4px; padding: 2px 7px;
  font-family: 'Cascadia Mono', Consolas, monospace; font-size: 11px; }
.row-desktop td { color: var(--fg-dim); }
.row-desktop .cell-name { font-weight: 500; color: var(--fg); }

.sub-head { display: flex; align-items: center; font-size: 13px; font-weight: 700; margin: 20px 0 6px; }
.badge { display: inline-flex; margin-right: 8px; padding: 1px 8px; border-radius: 4px;
  background: rgba(86, 212, 255, .12); border: 1px solid rgba(86, 212, 255, .3); color: var(--cyan);
  font-family: 'Cascadia Mono', Consolas, monospace; font-size: 10px; letter-spacing: .12em; }

.empty { text-align: center; padding: 26px 0 20px; border: 1px dashed var(--line2); border-radius: 4px; }
.empty .wave { opacity: .5; margin-bottom: 6px; }
.empty p { color: var(--fg-faint); font-size: 12.5px; margin: 6px 0 0; }

/* ===== 开关：checkbox 纯 CSS 改造（形状规则的唯一例外：开关轨道全圆） ===== */
.toggles { display: flex; flex-direction: column; gap: 14px; }
.switch-row { display: flex; align-items: center; gap: 12px; cursor: pointer; }
.switch { appearance: none; -webkit-appearance: none; width: 38px; height: 20px; margin: 0; flex: none;
  border-radius: 999px; background: #1c2937; border: 1px solid var(--line2); position: relative;
  cursor: pointer; transition: background .18s, border-color .18s; }
.switch::before { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px;
  border-radius: 50%; background: #7d8fa2; transition: transform .18s, background .18s; }
.switch:checked { background: rgba(86, 212, 255, .22); border-color: var(--cyan); }
.switch:checked::before { transform: translateX(18px); background: var(--cyan); }
.switch-label { font-size: 13px; display: flex; flex-direction: column; gap: 1px; }
.switch-label em { font-style: normal; font-size: 11px; color: #6b7f94; }

.chk { accent-color: var(--cyan); width: 15px; height: 15px; cursor: pointer; }

/* 动效降级：系统偏好减少动效时，入场动画与悬浮过渡直接关闭 */
@media (prefers-reduced-motion: reduce) {
  .mod { animation: none; }
  * { transition-duration: .01ms !important; }
}
</style>
