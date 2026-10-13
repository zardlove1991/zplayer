<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { fetchTvboxConfig, mapSiteToSite, parseTvboxConfig } from '@zplayer/shared/tvbox'
import { probeSite } from '@zplayer/shared/video'
import type { Site } from '@zplayer/shared/video'
import {
  loadSites,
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

const sites = ref<Site[]>([])
const loading = ref(true)

onMounted(async () => {
  sites.value = await loadSites()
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
    <h1>zplayer 接管助手 · 源管理</h1>
    <p class="hint">插件不带任何内置源。手动添加 CMS API，或粘贴 TVBox 订阅链接批量导入。导好的源供搜索与（批2）页面接管使用。</p>

    <section>
      <h2>手动添加</h2>
      <form class="row" @submit.prevent="addSite">
        <input v-model="form.name" placeholder="源名称（如：量子资源）" />
        <input v-model="form.url" placeholder="CMS API 地址 http(s)://" class="grow" />
        <select v-model="form.type">
          <option v-for="t in SITE_TYPES" :key="t.value" :value="t.value">{{ t.label }}</option>
        </select>
        <button type="button" :disabled="probing" @click="probe">{{ probing ? '探测中…' : '探测定型' }}</button>
        <button type="submit">添加</button>
      </form>
      <p v-if="probeNote" class="note">{{ probeNote }}</p>
      <p v-if="formError" class="note error">{{ formError }}</p>
    </section>

    <section>
      <h2>TVBox 订阅导入</h2>
      <form class="row" @submit.prevent="importTvbox">
        <input v-model="tvboxUrl" placeholder="订阅 URL http(s)://" class="grow" />
        <button type="submit" :disabled="importing">{{ importing ? '导入中…' : '导入' }}</button>
      </form>
      <p v-if="importSummary" class="note">{{ importSummary }}</p>
    </section>

    <section>
      <h2>JSON 配置导入（粘贴）</h2>
      <p class="hint">直接粘贴配置文本，两种格式通吃：TVBox 单仓配置（{"sites":[…]}/多仓 urls）、zplayer 源数组（[{"name","url","type"}]）。内容哈希锚定 id，同内容重复导入幂等。</p>
      <textarea v-model="jsonText" class="json-box" rows="5" placeholder='{"sites":[{"key":"量子","name":"量子资源","type":1,"api":"https://cj.lziapi.com/vod"}]}  或  [{"name":"量子资源","url":"https://cj.lziapi.com/vod","type":"t1"}]'></textarea>
      <div class="row">
        <button type="button" :disabled="jsonImporting" @click="importJson">{{ jsonImporting ? '导入中…' : '导入 JSON' }}</button>
      </div>
      <p v-if="jsonSummary" class="note">{{ jsonSummary }}</p>
    </section>

    <section>
      <h2>源列表（{{ sites.length }}）</h2>
      <p v-if="loading">加载中…</p>
      <p v-else-if="!sites.length" class="hint">还没有源。上面任选一种方式添加。</p>
      <table v-else>
        <thead>
          <tr><th>启用</th><th>名称</th><th>类型</th><th>地址</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-for="site in sites" :key="site.id">
            <td><input :checked="site.enabled !== false" type="checkbox" @change="onToggle(site, ($event.target as HTMLInputElement).checked)" /></td>
            <td>{{ site.name }}</td>
            <td><code>{{ site.type }}</code></td>
            <td class="url">{{ site.url }}</td>
            <td><button @click="onRemove(site)">删除</button></td>
          </tr>
        </tbody>
      </table>
    </section>

    <section>
      <h2>设置</h2>
      <div class="toggles">
        <label>
          <input :checked="pillEnabled" type="checkbox" @change="onTogglePill(($event.target as HTMLInputElement).checked)" />
          剧集页显示接管浮条（关闭后仍可从插件弹窗接管）
        </label>
        <label>
          <input :checked="adStripEnabled" type="checkbox" @change="onToggleAdStrip(($event.target as HTMLInputElement).checked)" />
          m3u8 广告过滤（ffzy/feifei 等广告 CDN 时长签名剥离）
        </label>
      </div>
    </section>
  </div>
</template>

<style scoped>
.toggles { display: flex; flex-direction: column; gap: 8px; }
.toggles label { display: flex; align-items: center; gap: 8px; }
</style>

<style scoped>
.page { max-width: 860px; margin: 0 auto; padding: 24px 16px; font-size: 14px; }
h1 { font-size: 20px; }
h2 { font-size: 15px; margin: 24px 0 8px; }
.hint { color: #999; }
.row { display: flex; gap: 8px; flex-wrap: wrap; }
.row input, .row select { min-width: 0; }
.grow { flex: 1; }
.json-box { width: 100%; box-sizing: border-box; font: 12px/1.5 ui-monospace, Menlo, monospace;
  padding: 8px; border: 1px solid #ddd; border-radius: 6px; resize: vertical; }
.note { color: #666; margin: 6px 0 0; white-space: pre-wrap; }
.note.error { color: #d63031; }
table { width: 100%; border-collapse: collapse; margin-top: 8px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #eee; }
td.url { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #888; }
code { background: #f2f2f2; border-radius: 3px; padding: 1px 4px; font-size: 12px; }
</style>
