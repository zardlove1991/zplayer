<!-- 磁力搜索（Torznab / torrents-csv）section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { reactive, ref } from 'vue'
import { NButton, NEmpty, NInput, NSelect, NSwitch, NTag, useMessage } from 'naive-ui'
import {
  TORRENT_SOURCE_KIND_LABELS, TorrentSearchError, useTorrentSearchStore,
  capsTorznab, normalizeTorznabEndpoint, normalizeTorrentsCsvBaseUrl, searchTorrentsCsv,
} from '@zplayer/shared/torrent-search'
import type { TorrentSearchSourceConfig, TorrentSearchSourceKind } from '@zplayer/shared/torrent-search'

defineOptions({ name: 'MagnetSearchSettings' })

const message = useMessage()

// === 磁力搜索（desktop；源配置与搜索历史仅存本机，不进 WebDAV 云同步）===
const magnetStore = useTorrentSearchStore()
const magnetForm = reactive({
  name: '',
  kind: 'torznab' as TorrentSearchSourceKind,
  baseURL: '',
  apiKey: '',
})
const magnetKindOptions = (Object.keys(TORRENT_SOURCE_KIND_LABELS) as TorrentSearchSourceKind[])
  // pansou/apibay 仅作内置默认源（服务在 shared 层写死/复用），不进自建源表单
  .filter(kind => kind !== 'pansou' && kind !== 'apibay')
  .map(kind => ({ label: TORRENT_SOURCE_KIND_LABELS[kind], value: kind }))
const magnetTestHints = ref<Record<string, string>>({})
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
  try {
    if (src.kind === 'torznab') {
      // caps 探测：成功回显服务端 title（bitmagnet/Prowlarr/Jackett 都会带）
      const caps = await capsTorznab({ endpoint: src.baseURL, apiKey: src.apiKey })
      magnetTestHints.value = { ...magnetTestHints.value, [src.id]: caps.title ? `连接成功：${caps.title}` : '连接成功' }
    }
    else {
      // torrents-csv 无 caps：发一次 size=1 的最小搜索当探活
      const rows = await searchTorrentsCsv({ baseURL: src.baseURL, sourceId: 'test', sourceName: 'test' }, 'test', { size: 1 })
      magnetTestHints.value = { ...magnetTestHints.value, [src.id]: `连接成功（测试搜索返回 ${rows.length} 条）` }
    }
  }
  catch (err) {
    const msg = err instanceof TorrentSearchError ? err.message : '连接失败'
    magnetTestHints.value = { ...magnetTestHints.value, [src.id]: `连接失败：${msg}` }
  }
  finally {
    magnetTestingId.value = ''
  }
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

function clearMagnetHistory() {
  magnetStore.clearHistory()
  message.success('磁力搜索历史已清空')
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">磁力搜索</h2>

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
        </div>
      </div>
      <div class="set-hint">常见自建：bitmagnet（DHT 自爬索引，http://host:3333/torznab/api）、Prowlarr（host:9696/索引器名/api）、Jackett（host:9117/api/v2.0/indexers/索引器名/results/torznab/api）、torrents-csv（http://host:9090）。</div>
      <div class="set-hint">公开仓库不内置任何源；搜索结果一键接入「磁力下载」链路，源配置与历史仅存本机。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">搜索源</h3>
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
      <template v-if="magnetStore.sources.length">
        <div v-for="src in magnetStore.sources" :key="src.id" class="magnet-source-row">
          <div class="magnet-source-info">
            <div class="magnet-source-name">
              {{ src.name }}
              <n-tag size="tiny" round :bordered="false">{{ src.kind }}</n-tag>
            </div>
            <div class="magnet-source-url" :title="src.baseURL">{{ src.baseURL }}</div>
            <div v-if="magnetTestHints[src.id]" class="magnet-source-hint" :class="{ 'magnet-source-hint--bad': magnetTestHints[src.id]?.startsWith('连接失败') }">
              {{ magnetTestHints[src.id] }}
            </div>
          </div>
          <div class="magnet-source-actions">
            <n-switch size="small" :value="src.enabled" @update:value="v => magnetStore.toggleSource(src.id, v)" />
            <n-button size="tiny" :loading="magnetTestingId === src.id" @click="testMagnetSource(src)">测试连接</n-button>
            <n-button size="tiny" quaternary type="error" @click="onRemoveMagnetSource(src.id)">
              {{ magnetRemoveArmed === src.id ? '确认删除' : '删除' }}
            </n-button>
          </div>
        </div>
      </template>
      <n-empty v-else description="暂无自建搜索源（TPB 索引与内置聚合默认可用）" size="small" />
    </section>

    <section class="setting-section">
      <h3 class="section-title">数据管理</h3>
      <div class="set-row">
        <span class="set-text">磁力搜索历史</span>
        <n-button size="small" :disabled="!magnetStore.searchHistory.length" @click="clearMagnetHistory">清空历史</n-button>
      </div>
      <div class="set-hint">当前保留 {{ magnetStore.searchHistory.length }} 条搜索记录，仅存本机、不进云同步。</div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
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
.form-actions { display: flex; gap: 12px; margin-top: 4px; }

/* ===== 磁力搜索源行（与 tvbox/emby/news 复用同一行式布局，类名随原样搬运） ===== */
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
.magnet-source-hint {
  margin-top: 4px;
  font-size: 12px;
  color: var(--success);
}
.magnet-source-hint--bad { color: var(--danger); }
.magnet-source-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
