<!-- 磁力搜索（Torznab / torrents-csv / web 规则源）section。
     2026-11-14 重做：源列表从旧行式布局升级为 Sources.vue 的卡片家族
     （stats 行 + card-grid + data-card + rz-toggle/rz-mini-chip），新增
     web 规则包导入弹窗（parseRegularsJson）与编辑弹窗（web 源可改规则 JSON）。 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { NButton, NEmpty, NIcon, NInput, NModal, NSelect, NSwitch, NTag, useMessage } from 'naive-ui'
import { FolderOpenOutline, PowerOutline, ServerOutline } from '@vicons/ionicons5'
import {
  TORRENT_SOURCE_KIND_LABELS, TorrentSearchError, useTorrentSearchStore,
  capsTorznab, normalizeTorznabEndpoint, normalizeTorrentsCsvBaseUrl, searchTorrentsCsv,
  parseRegularsJson, searchWeb,
} from '@zplayer/shared/torrent-search'
import type { TorrentEngineRule, TorrentSearchSourceConfig, TorrentSearchSourceKind } from '@zplayer/shared/torrent-search'

defineOptions({ name: 'MagnetSearchSettings' })

const message = useMessage()

// === 磁力搜索（desktop；源配置进云同步，搜索历史仅存本机）===
const magnetStore = useTorrentSearchStore()
const magnetForm = reactive({
  name: '',
  kind: 'torznab' as TorrentSearchSourceKind,
  baseURL: '',
  apiKey: '',
})
const magnetKindOptions = (Object.keys(TORRENT_SOURCE_KIND_LABELS) as TorrentSearchSourceKind[])
  // pansou/apibay 仅作内置默认源（服务在 shared 层写死/复用）；web 源没有规则 JSON 没法手动建
  //（规则随插件清单下发），手动加 web 源走「导入规则包」弹窗
  .filter(kind => kind !== 'pansou' && kind !== 'apibay' && kind !== 'web')
  .map(kind => ({ label: TORRENT_SOURCE_KIND_LABELS[kind], value: kind }))

/** 卡片类型徽标短文案（TORRENT_SOURCE_KIND_LABELS 是下拉长文案，卡片放不下） */
const KIND_BADGE_LABELS: Record<TorrentSearchSourceKind, string> = {
  web: '网页',
  torznab: 'Torznab',
  'torrents-csv': 'CSV',
  pansou: '聚合',
  apibay: 'TPB',
}

/** 测试连接状态（卡片 health-line）：ok 绿点 / 失败红点 / 无记录灰点 */
const magnetTestHints = ref<Record<string, { ok: boolean, msg: string }>>({})
const magnetTestingId = ref('')

async function addMagnetSource() {
  // 添加前按对应协议规范化一次，尽早暴露地址错误；入库存原始输入（请求前还会再规范化）
  try {
    if (magnetForm.kind === 'torznab') normalizeTorznabEndpoint(magnetForm.baseURL)
    else normalizeTorrentsCsvBaseUrl(magnetForm.baseURL)
  }
  catch (err) {
    message.error(err instanceof TorrentSearchError ? err.message : '服务地址无效')
    return
  }
  magnetStore.addSource({
    name: magnetForm.name || (magnetForm.kind === 'torznab' ? 'Torznab 源' : 'torrents-csv 源'),
    kind: magnetForm.kind,
    baseURL: magnetForm.baseURL,
    apiKey: magnetForm.apiKey || undefined,
  })
  magnetForm.name = ''
  magnetForm.baseURL = ''
  magnetForm.apiKey = ''
  message.success('搜索源已添加')
}

async function testMagnetSource(src: TorrentSearchSourceConfig) {
  if (magnetTestingId.value) return
  magnetTestingId.value = src.id
  const setHint = (ok: boolean, msg: string) => {
    magnetTestHints.value = { ...magnetTestHints.value, [src.id]: { ok, msg } }
  }
  try {
    if (src.kind === 'web') {
      if (!src.rule) { setHint(false, '网页源缺少规则（插件清单缺失或坏源）'); return }
      // web 源无 caps 协议：按真实关键词发一次搜索当探活（规则解析链全程走通才算成功）
      const rows = await searchWeb({ rule: src.rule, baseURL: src.baseURL, sourceId: src.id, sourceName: src.name }, 'test', { timeout: 15000 })
      setHint(true, `连接成功（测试搜索返回 ${rows.length} 条）`)
    }
    else if (src.kind === 'torznab') {
      // caps 探测：成功回显服务端 title（bitmagnet/Prowlarr/Jackett 都会带）
      const caps = await capsTorznab({ endpoint: src.baseURL, apiKey: src.apiKey })
      setHint(true, caps.title ? `连接成功：${caps.title}` : '连接成功')
    }
    else {
      // torrents-csv 无 caps：发一次 size=1 的最小搜索当探活
      const rows = await searchTorrentsCsv({ baseURL: src.baseURL, sourceId: 'test', sourceName: 'test' }, 'test', { size: 1 })
      setHint(true, `连接成功（测试搜索返回 ${rows.length} 条）`)
    }
  }
  catch (err) {
    setHint(false, `连接失败：${err instanceof TorrentSearchError ? err.message : '连接失败'}`)
  }
  finally {
    magnetTestingId.value = ''
  }
}

function testDotClass(id: string): string {
  const hint = magnetTestHints.value[id]
  return hint ? (hint.ok ? 'ok' : 'bad') : ''
}
function testStatusText(id: string): string {
  return magnetTestHints.value[id]?.msg || '未测试'
}

function removeMagnetSource(id: string) {
  magnetStore.removeSource(id)
  const hints = { ...magnetTestHints.value }
  delete hints[id]
  magnetTestHints.value = hints
}

// 删除源是破坏性操作：两段式确认（第一次点进入武装态 3 秒，再点才真删），不做弹窗打断
const magnetRemoveArmed = ref('')
let magnetRemoveArmTimer: ReturnType<typeof setTimeout> | null = null
function onRemoveMagnetSource(id: string) {
  if (magnetRemoveArmTimer) clearTimeout(magnetRemoveArmTimer)
  if (magnetRemoveArmed.value === id) {
    magnetRemoveArmed.value = ''
    removeMagnetSource(id)
    message.success('搜索源已删除')
    return
  }
  magnetRemoveArmed.value = id
  magnetRemoveArmTimer = setTimeout(() => {
    magnetRemoveArmed.value = ''
  }, 3000)
}

// S-6 审核修复：组件卸载时清武装态定时器（不让悬挂句柄在卸载后翻转已失效的 ref）
onBeforeUnmount(() => {
  if (magnetRemoveArmTimer) clearTimeout(magnetRemoveArmTimer)
})

// === 导入规则包（纸鸢磁力 regulars.json → web 源批量 upsert） ===
const showImportModal = ref(false)
const importText = ref('')
const importing = ref(false)

function confirmImport(): boolean {
  if (!importText.value.trim()) { message.error('请粘贴规则包 JSON'); return false }
  importing.value = true
  try {
    const items = parseRegularsJson(importText.value)
    if (!items.length) { message.error('规则包中没有可导入的网页源'); return false }
    // 手动导入不带 updatedAt → importWebSources 以 Date.now() 盖章（LWW 会覆盖同 id 源）。
    // 插件清单是插件源的唯一事实源，手动导入仅作应急/补充。
    const res = magnetStore.importWebSources(items)
    message.success(`导入 ${items.length} 个网页源（新增 ${res.added} / 更新 ${res.updated} / 跳过 ${res.skipped}）`)
    showImportModal.value = false
    importText.value = ''
    return true
  }
  catch (err) {
    message.error(err instanceof TorrentSearchError ? err.message : '导入失败')
    return false
  }
  finally {
    importing.value = false
  }
}

// === 编辑弹窗（torznab/torrents-csv 改地址；web 源可改规则 JSON 应对站点改版/域名轮换） ===
const showEditModal = ref(false)
const editingId = ref<string | null>(null)
const editingSource = computed(() => magnetStore.sources.find(s => s.id === editingId.value) ?? null)
const editKind = computed<TorrentSearchSourceKind>(() => editingSource.value?.kind ?? 'torznab')
const editForm = reactive({
  name: '',
  baseURL: '',
  apiKey: '',
  ruleText: '',
})

function openEditSource(src: TorrentSearchSourceConfig) {
  editingId.value = src.id
  editForm.name = src.name
  editForm.baseURL = src.baseURL
  editForm.apiKey = src.apiKey || ''
  editForm.ruleText = src.rule ? JSON.stringify(src.rule, null, 2) : ''
  showEditModal.value = true
}

function closeEditModal() {
  showEditModal.value = false
  editingId.value = null
}

function saveEditSource(): boolean {
  const id = editingId.value
  if (!id) return false
  // S-5 审核修复：弹窗存续期间源可能已被删除/云同步覆盖——按 store 现值判定，
  // 源不在时拒绝保存（阻止弹窗关闭），防止把 patch 打到不存在的 id 上造成假保存
  const liveSource = magnetStore.sources.find(s => s.id === id)
  if (!liveSource) {
    message.error('源已不存在（可能已被删除或云同步覆盖）')
    return false
  }
  if (!editForm.name.trim()) { message.error('请填写名称'); return false }
  if (!editForm.baseURL.trim()) { message.error('请填写服务地址'); return false }
  const baseURL = editForm.baseURL.trim()
  // S-4.1 审核修复：保存时按类型校验地址，坏地址早失败（torznab/CSV 走各自规范化，web 要求合法 http(s) URL）
  try {
    if (liveSource.kind === 'torznab') normalizeTorznabEndpoint(baseURL)
    else if (liveSource.kind === 'torrents-csv') normalizeTorrentsCsvBaseUrl(baseURL)
    else {
      const parsedUrl = new URL(baseURL)
      if (!/^https?:$/.test(parsedUrl.protocol)) throw new Error('not http(s)')
    }
  }
  catch (err) {
    message.error(liveSource.kind === 'web' ? '服务地址不是合法的 http(s) URL' : err instanceof TorrentSearchError ? err.message : '服务地址无效')
    return false
  }
  const patch: Partial<Omit<TorrentSearchSourceConfig, 'id'>> = {
    name: editForm.name.trim(),
    baseURL,
    apiKey: editForm.apiKey.trim() || undefined,
  }
  if (liveSource.kind === 'web') {
    // 极简结构校验：parser.itemFields.title 是列表解析的最小可用条件（缺了必出空结果）
    let parsed: unknown
    try {
      parsed = JSON.parse(editForm.ruleText)
    }
    catch {
      message.error('规则 JSON 不是合法 JSON')
      return false
    }
    const rule = parsed as TorrentEngineRule
    if (!rule || typeof rule !== 'object' || !rule.parser?.itemFields?.title) {
      message.error('规则 JSON 不合法（缺少 parser.itemFields.title）')
      return false
    }
    // S-4.2 审核修复：headers 键统一小写（HTTP 头不区分大小写，大小写混存会与缺省头拼出重复键）
    if (rule.headers && typeof rule.headers === 'object') {
      rule.headers = Object.fromEntries(Object.entries(rule.headers).map(([k, v]) => [k.toLowerCase(), String(v)]))
    }
    patch.rule = rule
    // S-4.3 审核修复：绝对 searchPath 指向旧域名时提醒（域名轮换需同步改规则；仅提示，不阻断保存）
    if (/^https?:\/\//i.test(rule.searchPath) && new URL(rule.searchPath).host !== new URL(baseURL).host) {
      message.warning('规则 searchPath 是绝对地址且指向旧域名，域名轮换需在规则 JSON 里同步修改 searchPath')
    }
  }
  magnetStore.updateSource(id, patch) // store 侧盖 updatedAt（云同步 LWW）
  message.success('已保存')
  showEditModal.value = false
  editingId.value = null
  return true
}

function clearMagnetHistory() {
  magnetStore.clearHistory()
  message.success('磁力搜索历史已清空')
}
</script>

<template>
  <div class="settings-panel magnet-panel">
    <h2 class="panel-title font-display">磁力搜索</h2>

    <!-- ===== 搜索源（卡片网格家族，对齐 Sources.vue 源管理 redesign） ===== -->
    <section class="setting-section">
      <h3 class="section-title">搜索源</h3>

      <div v-if="magnetStore.sources.length" class="source-stats">
        <div class="stat-item">
          <div class="stat-value-row">
            <n-icon :size="13"><ServerOutline /></n-icon>
            <span class="stat-value">{{ magnetStore.sources.length }}</span>
          </div>
          <span class="stat-label">搜索源</span>
        </div>
        <div class="stat-item">
          <div class="stat-value-row">
            <n-icon :size="13"><PowerOutline /></n-icon>
            <span class="stat-value">{{ magnetStore.enabledSources.length }}</span>
          </div>
          <span class="stat-label">已启用</span>
        </div>
      </div>

      <div v-if="magnetStore.sources.length" class="card-grid">
        <div
          v-for="(src, idx) in magnetStore.sources"
          :key="src.id"
          class="data-card"
          :class="{ 'is-off': !src.enabled }"
          :style="{ '--i': idx }"
        >
          <div class="card-head">
            <div class="card-title-row">
              <span class="card-name">{{ src.name }}</span>
              <span class="type-badge">{{ KIND_BADGE_LABELS[src.kind] }}</span>
              <span v-if="src.kind === 'web'" class="plugin-badge">插件</span>
            </div>
            <button
              type="button"
              class="rz-toggle"
              :class="{ on: src.enabled }"
              :aria-pressed="src.enabled"
              :title="src.enabled ? '点击停用' : '点击启用'"
              @click="magnetStore.toggleSource(src.id)"
            ></button>
          </div>

          <div class="card-url" :title="src.baseURL">{{ src.baseURL }}</div>

          <div class="health-line">
            <span class="health-dot" :class="testDotClass(src.id)"></span>
            <span class="health-text" :class="testDotClass(src.id)">{{ testStatusText(src.id) }}</span>
          </div>

          <div class="card-divider"></div>
          <div class="card-foot">
            <span class="status-dot" :class="{ on: src.enabled }"></span>
            <span class="status-text">{{ src.enabled ? '已启用' : '已停用' }}</span>
            <div class="card-actions">
              <button class="rz-mini-chip" :disabled="magnetTestingId === src.id" @click="testMagnetSource(src)">
                {{ magnetTestingId === src.id ? '测试中…' : '测试连接' }}
              </button>
              <button class="rz-mini-chip" @click="openEditSource(src)">编辑</button>
              <button class="rz-mini-chip danger" @click="onRemoveMagnetSource(src.id)">
                {{ magnetRemoveArmed === src.id ? '确认删除' : '删除' }}
              </button>
            </div>
          </div>
        </div>
      </div>
      <n-empty v-else description="暂无自建搜索源（TPB 索引与内置聚合默认可用，网页源随插件导入）" size="small" />

      <!-- 内置默认源两行（开箱即用，不进卡片网格：无地址可测、只有开关语义） -->
      <div class="builtin-rows">
        <div class="magnet-source-row">
          <div class="magnet-source-info">
            <div class="magnet-source-name">TPB 索引 <n-tag size="tiny" round :bordered="false">apibay</n-tag></div>
            <div class="magnet-source-url">ThePirateBay 官方 API（apibay.org），做种/体积数据齐全；英文关键词覆盖强、中文较弱</div>
          </div>
          <div class="magnet-source-actions">
            <n-switch v-model:value="magnetStore.builtinApibayEnabled" size="small" />
          </div>
        </div>
        <div class="magnet-source-row">
          <div class="magnet-source-info">
            <div class="magnet-source-name">内置聚合 <n-tag size="tiny" round :bordered="false">pansou</n-tag></div>
            <div class="magnet-source-url">复用网盘搜索的服务配置，打开磁力搜索页自动拉起内置服务；中文 TG 资源聚合</div>
          </div>
          <div class="magnet-source-actions">
            <n-switch v-model:value="magnetStore.builtinPansouEnabled" size="small" />
          </div>
        </div>
      </div>
    </section>

    <!-- ===== 添加搜索源（torznab / torrents-csv 表单照旧） ===== -->
    <section class="setting-section">
      <h3 class="section-title">添加搜索源</h3>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">源名称（可选，留空按类型命名）</label>
          <n-input v-model:value="magnetForm.name" placeholder="我的 bitmagnet" />
        </div>
        <div class="form-row">
          <label class="form-label">类型</label>
          <n-select v-model:value="magnetForm.kind" :options="magnetKindOptions" />
        </div>
        <div class="form-row">
          <label class="form-label">服务地址</label>
          <n-input
            v-model:value="magnetForm.baseURL"
            placeholder="torznab 填 API 端点；torrents-csv 填服务根地址"
            @blur="magnetForm.baseURL = magnetForm.baseURL.trim()"
          />
        </div>
        <div v-if="magnetForm.kind === 'torznab'" class="form-row">
          <label class="form-label">API Key（无鉴权自建实例可留空；粘贴含 apikey 的完整 Torznab URL 会自动剥离）</label>
          <n-input v-model:value="magnetForm.apiKey" type="password" show-password-on="click" placeholder="留空 = 服务未开鉴权" />
        </div>
        <div class="form-actions">
          <n-button type="primary" @click="addMagnetSource">添加源</n-button>
          <button class="rz-ghost" @click="showImportModal = true">
            <n-icon :size="15"><FolderOpenOutline /></n-icon>
            导入规则包
          </button>
        </div>
      </div>
      <div class="set-hint">常见自建：bitmagnet（DHT 自爬索引，http://host:3333/torznab/api）、Prowlarr（host:9696/索引器名/api）、Jackett（host:9117/api/v2.0/indexers/索引器名/results/torznab/api）、torrents-csv（http://host:9090）。</div>
      <div class="set-hint">网页源（规则抓取）不在此表单添加：规则 JSON 随纸鸢磁力插件清单导入，走「导入规则包」。</div>
    </section>

    <!-- ===== 数据管理 ===== -->
    <section class="setting-section">
      <h3 class="section-title">数据管理</h3>
      <div class="set-row">
        <span class="set-text">磁力搜索历史</span>
        <n-button size="small" :disabled="!magnetStore.searchHistory.length" @click="clearMagnetHistory">清空历史</n-button>
      </div>
      <div class="set-hint">搜索历史仅存本机、不进云同步（当前保留 {{ magnetStore.searchHistory.length }} 条）；源配置已进云同步（跨设备复用）。</div>
    </section>

    <!-- 导入规则包弹窗（Sources.vue JSON 导入同款结构） -->
    <n-modal
      v-model:show="showImportModal"
      preset="dialog"
      title="导入规则包"
      positive-text="确认导入"
      negative-text="取消"
      :loading="importing"
      @positive-click="confirmImport"
      @negative-click="showImportModal = false"
    >
      <div class="form-content">
        <div class="form-field">
          <label class="field-label">粘贴纸鸢磁力 regulars.json（configName/regulars 数组或裸数组均可）</label>
          <n-input v-model:value="importText" type="textarea" :rows="8" placeholder='{"configName":"…","regulars":[…]}' />
        </div>
        <div class="modal-hint">手动导入以当前时间盖章覆盖同 id 网页源（插件清单是插件源的唯一事实源，手动导入仅作应急/补充）。</div>
      </div>
    </n-modal>

    <!-- 编辑弹窗（Sources.vue 编辑同款结构） -->
    <n-modal
      v-model:show="showEditModal"
      preset="dialog"
      title="编辑搜索源"
      positive-text="保存"
      negative-text="取消"
      :closable="false"
      :close-on-click-outside="false"
      @positive-click="saveEditSource"
      @negative-click="closeEditModal"
    >
      <div class="form-content">
        <div class="form-field">
          <label class="field-label">名称</label>
          <n-input v-model:value="editForm.name" placeholder="给源起个名" />
        </div>
        <div class="form-field">
          <label class="field-label">类型</label>
          <n-input :value="KIND_BADGE_LABELS[editKind]" disabled />
        </div>
        <div class="form-field">
          <label class="field-label">服务地址</label>
          <n-input v-model:value="editForm.baseURL" placeholder="https://..." />
        </div>
        <div v-if="editKind === 'torznab'" class="form-field">
          <label class="field-label">API Key（无鉴权自建实例可留空）</label>
          <n-input v-model:value="editForm.apiKey" type="password" show-password-on="click" placeholder="留空 = 服务未开鉴权" />
        </div>
        <div v-if="editKind === 'web'" class="form-field">
          <label class="field-label">规则 JSON（parser.itemFields.title 必须存在）</label>
          <n-input v-model:value="editForm.ruleText" type="textarea" :rows="10" class="rule-textarea" />
        </div>
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
/* 卡片网格需要宽度：对齐 Sources embedded 形态放宽 max-width。
   双类选择器抬特异性——Settings.vue 骨架也有 .settings-panel { max-width: 680px }
   （scoped 规则作用于子组件根节点），单类写法会按样式注入顺序被反超。 */
.settings-panel.magnet-panel { padding: 4px 8px; max-width: none; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.webdav-form { display: flex; flex-direction: column; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.form-actions { display: flex; align-items: center; gap: 12px; margin-top: 4px; }

/* ===== 统计概览（Sources.vue Stats Row 同款：图标 accent 色 + mono 值 + 弱化标签，两格） ===== */
.source-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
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
.stat-label { font-size: 11.5px; color: var(--text-muted); }

/* ===== 搜索源卡片网格（Sources.vue 同款 auto-fill：宽窗口自动加列，min 340 保证 foot chips 不挤爆） ===== */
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
.data-card.is-off { opacity: 0.62; }
.data-card.is-off:hover { opacity: 0.85; }

/* 卡片头部（名称 + 类型徽标 + 插件徽标 + toggle） */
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
/* web 源「插件」小徽标（来源 = 纸鸢磁力插件清单下发，与手动添加的协议源区分） */
.plugin-badge {
  flex-shrink: 0;
  padding: 2px 6px;
  border-radius: 6px;
  background: color-mix(in oklab, var(--accent) 12%, transparent);
  color: var(--accent);
  font-family: var(--font-mono, monospace);
  font-size: 10px;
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

/* 测试状态行（Sources.vue health-line 同款；测试连接两态：成功绿 / 失败红 / 未测灰） */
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
.health-dot.ok { background: var(--success); }
.health-dot.bad { background: var(--danger); }
.health-text {
  min-width: 0;
  flex: 1;
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.health-text.ok { color: var(--success); }
.health-text.bad { color: var(--danger); }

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

/* 弹窗表单（Sources.vue form-content 同款） */
.form-content { display: flex; flex-direction: column; gap: 14px; padding-top: 8px; }
.form-field { display: flex; flex-direction: column; gap: 6px; }
.field-label { font-size: 12px; color: var(--text-muted); font-weight: 500; }
.modal-hint { font-size: 12px; color: var(--text-muted); line-height: 1.6; }
.rule-textarea :deep(textarea) {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
}

/* ===== 内置默认源两行（与 tvbox/emby/news 复用同一行式布局，类名随原样搬运） ===== */
.builtin-rows { margin-top: 16px; }
.magnet-source-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.magnet-source-row:last-of-type { border-bottom: none; }
.magnet-source-info { flex: 1; min-width: 0; }
.magnet-source-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.magnet-source-url {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-muted);
  font-family: var(--font-mono, monospace);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.magnet-source-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
