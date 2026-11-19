<!-- TVBox 导入 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { reactive, ref } from 'vue'
import { NButton, NCheckbox, NEmpty, NInput, NSelect, NSwitch, useMessage } from 'naive-ui'
import { fetchTvboxConfig, parseTvboxConfig, useTvboxConfig, useTvboxStore } from '@zplayer/shared/tvbox'
import type { TvboxMultiRepoEntry, TvboxSubscription } from '@zplayer/shared/tvbox'
import { getDesktopPlatform } from '@/platform/current'

defineOptions({ name: 'TvboxSettings' })

const message = useMessage()

// === TVBox 配置导入：订阅管理 + 同步（业务逻辑在 @zplayer/shared/tvbox） ===
const tvboxStore = useTvboxStore()
const { syncSubscription: syncTvboxSubscription, cleanupSubscription: cleanupTvboxSubscription } = useTvboxConfig()
const tvboxForm = reactive({ name: '', url: '' })
const tvboxAdding = ref(false)
const tvboxAddHint = ref('')
const tvboxMultiEntries = ref<TvboxMultiRepoEntry[] | null>(null)
const tvboxMultiSelected = ref<string[]>([])
const tvboxSyncingIds = ref<string[]>([])
const tvboxRemoveArmed = ref('')
const tvboxShowSkipped = ref('')

/** 自动同步间隔选项（分钟）。每周 = 10080 */
const tvboxIntervalOptions = [
  { label: '每 6 小时', value: 360 },
  { label: '每 12 小时', value: 720 },
  { label: '每 24 小时', value: 1440 },
  { label: '每周', value: 10080 },
]

function tvboxFormatTime(ts?: number): string {
  if (!ts) return '从未同步'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function tvboxResetAddForm() {
  tvboxForm.name = ''
  tvboxForm.url = ''
  tvboxMultiEntries.value = null
  tvboxMultiSelected.value = []
}

async function addTvboxSubscription() {
  const url = tvboxForm.url.trim()
  if (!url || tvboxAdding.value) return
  // 重复 URL：提示后直接重新同步拉最新配置（重导入=更新语义，对齐 Marco
  // ConfigLibrary.remember；store 层 addSubscription 同 URL 幂等双保险）
  if (tvboxStore.subscriptions.some(s => s.url === url)) {
    const existing = tvboxStore.subscriptions.find(s => s.url === url)!
    message.warning(`订阅「${existing.name}」已存在，开始重新同步拉取最新配置…`)
    await runTvboxSync(existing)
    return
  }
  tvboxAdding.value = true
  tvboxAddHint.value = ''
  try {
    const text = await fetchTvboxConfig(url)
    const parsed = parseTvboxConfig(text, url)
    if (parsed.kind === 'multi') {
      tvboxMultiEntries.value = parsed.entries
      tvboxMultiSelected.value = []
      return
    }
    const sub = tvboxStore.addSubscription({ name: tvboxForm.name, url })
    tvboxResetAddForm()
    message.success(`订阅「${sub.name}」已添加，开始首次同步…`)
    await runTvboxSync(sub)
  }
  catch (err) {
    tvboxAddHint.value = err instanceof Error ? err.message : '添加失败'
  }
  finally {
    tvboxAdding.value = false
  }
}

async function addTvboxMultiSelection() {
  const already = new Set(tvboxStore.subscriptions.map(s => s.url))
  const entries = (tvboxMultiEntries.value ?? [])
    .filter(e => tvboxMultiSelected.value.includes(e.url) && !already.has(e.url))
  if (!entries.length) {
    message.info('所选子配置均已添加')
    return
  }
  for (const e of entries) {
    tvboxStore.addSubscription({ name: e.name ?? '', url: e.url })
  }
  tvboxResetAddForm()
  message.success(`已添加 ${entries.length} 个子配置，可逐个点「同步」拉取源`)
}

async function runTvboxSync(sub: TvboxSubscription) {
  if (tvboxSyncingIds.value.includes(sub.id)) return
  tvboxSyncingIds.value = [...tvboxSyncingIds.value, sub.id]
  try {
    // drpy 客户端引擎源需要本地引擎网关（M3）：同步前按需拉起，失败不阻塞其他源导入
    let drpyGatewayUrl = ''
    try {
      const res = await getDesktopPlatform().legacy.invoke<{ ok?: boolean, url?: string, token?: string }>('zplayer:drpy:ensure')
      if (res?.ok && res.url && res.token) drpyGatewayUrl = `${res.url}/drpy?drpy_token=${res.token}`
    } catch { /* 网关不可用时 drpy 源按「未就绪」跳过 */ }
    const r = await syncTvboxSubscription(sub, { drpyGatewayUrl })
    message.success(`同步完成：点播 +${r.sitesAdded}/更新${r.sitesUpdated}，直播 +${r.livesAdded}/更新${r.livesUpdated}，跳过 ${r.skipped.length}`)
  }
  catch (err) {
    message.error(`同步失败：${err instanceof Error ? err.message : '未知错误'}`)
  }
  finally {
    tvboxSyncingIds.value = tvboxSyncingIds.value.filter(id => id !== sub.id)
  }
}

/** 两步确认删除订阅；删除隐含清源——源 id 命名空间归订阅所有，行没了清源入口就没了，
 *  不先清的话 v1.0 导入的几百个死源会永久孤儿化 */
function onRemoveTvbox(sub: TvboxSubscription) {
  if (tvboxRemoveArmed.value !== sub.id) {
    tvboxRemoveArmed.value = sub.id
    return
  }
  tvboxRemoveArmed.value = ''
  const cleaned = cleanupTvboxSubscription(sub)
  tvboxStore.removeSubscription(sub.id)
  message.success(`订阅已删除，同时清理其导入的源：点播 ${cleaned.sites} 个、直播 ${cleaned.lives} 个`)
}

const tvboxCleanupArmed = ref('')

/** 两步确认后清掉该订阅导入的全部点播/直播源（映射规则收紧后旧死源用它清） */
function onCleanupTvbox(sub: TvboxSubscription) {
  if (tvboxCleanupArmed.value !== sub.id) {
    tvboxCleanupArmed.value = sub.id
    return
  }
  tvboxCleanupArmed.value = ''
  const r = cleanupTvboxSubscription(sub)
  message.success(`已清理该订阅导入的源：点播 ${r.sites} 个、直播 ${r.lives} 个`)
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">TVBox 导入</h2>

    <section class="setting-section">
      <h3 class="section-title">添加配置订阅</h3>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">名称（可选）</label>
          <n-input v-model:value="tvboxForm.name" placeholder="我的 TVBox 配置" />
        </div>
        <div class="form-row">
          <label class="form-label">配置地址（TVBox JSON / LunaTV 配置 / 多仓 fast.json）</label>
          <n-input
            v-model:value="tvboxForm.url"
            placeholder="https://…/config.json 或 LunaTV-config.txt"
            @blur="tvboxForm.url = tvboxForm.url.trim()"
          />
        </div>
        <div class="form-actions">
          <n-button type="primary" :loading="tvboxAdding" @click="addTvboxSubscription">添加订阅</n-button>
        </div>
      </div>
      <div v-if="tvboxAddHint" class="set-hint">{{ tvboxAddHint }}</div>
      <div class="set-hint">配置地址用户自备（TVBox / 影视仓 / OK影视 生态的公开配置仓库均可）；本应用不内置任何配置地址。添加后自动首次同步。</div>
    </section>

    <section v-if="tvboxMultiEntries" class="setting-section">
      <h3 class="section-title">多仓子配置（{{ tvboxMultiEntries.length }}）</h3>
      <div v-for="e in tvboxMultiEntries" :key="e.url" class="set-row">
        <n-checkbox
          :checked="tvboxMultiSelected.includes(e.url)"
          @update:checked="v => tvboxMultiSelected = v ? [...tvboxMultiSelected, e.url] : tvboxMultiSelected.filter(u => u !== e.url)"
        >
          {{ e.name ?? e.url }}
        </n-checkbox>
      </div>
      <div class="form-actions">
        <n-button type="primary" :disabled="!tvboxMultiSelected.length" @click="addTvboxMultiSelection">添加所选（{{ tvboxMultiSelected.length }}）</n-button>
        <n-button quaternary @click="tvboxResetAddForm">取消</n-button>
      </div>
      <div class="set-hint">该地址是多仓配置：勾选想要的子配置逐个添加为订阅（子配置间共享爬虫引擎时无需重复处理）。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">订阅列表（{{ tvboxStore.subscriptions.length }}）</h3>
      <n-empty v-if="!tvboxStore.subscriptions.length" description="暂无订阅，粘贴上方配置地址添加" />
      <div v-for="sub in tvboxStore.subscriptions" :key="sub.id" class="magnet-source-row">
        <div class="magnet-source-info">
          <div class="magnet-source-name">{{ sub.name }}</div>
          <div class="magnet-source-url" :title="sub.url">{{ sub.url }}</div>
          <div class="magnet-source-hint">
            上次同步：{{ tvboxFormatTime(sub.lastSyncAt) }}<template v-if="sub.lastResult"> · 点播 +{{ sub.lastResult.sitesAdded }}/更新{{ sub.lastResult.sitesUpdated }} · 直播 +{{ sub.lastResult.livesAdded }}/更新{{ sub.lastResult.livesUpdated }}</template>
          </div>
          <div class="tvbox-scope-row">
            <n-checkbox
              size="small"
              :checked="sub.importSites"
              @update:checked="v => tvboxStore.updateSubscription(sub.id, { importSites: v })"
            >
              点播
            </n-checkbox>
            <n-checkbox
              size="small"
              :checked="sub.importLives"
              @update:checked="v => tvboxStore.updateSubscription(sub.id, { importLives: v })"
            >
              直播
            </n-checkbox>
            <n-switch
              size="small"
              :value="!!sub.autoSync"
              @update:value="v => tvboxStore.updateSubscription(sub.id, { autoSync: v })"
            />
            <span class="tvbox-scope-label">自动</span>
            <n-select
              v-if="sub.autoSync"
              size="tiny"
              style="width: 108px;"
              :value="sub.autoSyncIntervalMinutes ?? 720"
              :options="tvboxIntervalOptions"
              @update:value="v => tvboxStore.updateSubscription(sub.id, { autoSyncIntervalMinutes: v })"
            />
          </div>
          <div v-if="sub.lastResult?.skipped.length" class="magnet-source-hint">
            <n-button text size="tiny" @click="tvboxShowSkipped = tvboxShowSkipped === sub.id ? '' : sub.id">
              跳过 {{ sub.lastResult.skipped.length }} 个源（点击{{ tvboxShowSkipped === sub.id ? '收起' : '展开' }}）
            </n-button>
            <div v-if="tvboxShowSkipped === sub.id" class="tvbox-skip-list">
              <div v-for="(s, i) in sub.lastResult.skipped" :key="i" class="tvbox-skip-item">{{ s.name }}：{{ s.reason }}</div>
            </div>
          </div>
        </div>
        <div class="magnet-source-actions">
          <n-switch size="small" :value="sub.enabled" @update:value="v => tvboxStore.updateSubscription(sub.id, { enabled: v })" />
          <n-button size="tiny" :loading="tvboxSyncingIds.includes(sub.id)" :disabled="!sub.enabled" @click="runTvboxSync(sub)">同步</n-button>
          <n-button size="tiny" quaternary type="warning" @click="onCleanupTvbox(sub)">
            {{ tvboxCleanupArmed === sub.id ? '确认清理' : '清源' }}
          </n-button>
          <n-button size="tiny" quaternary type="error" @click="onRemoveTvbox(sub)">
            {{ tvboxRemoveArmed === sub.id ? '确认删除并清源' : '删除' }}
          </n-button>
        </div>
      </div>
      <div class="set-hint">开关控制订阅是否参与同步；点播/直播勾选决定导入范围；「自动」开定时拉取（应用运行中每到期自动静默同步，失败退避 30 分钟重试）。导入的点播源随「源管理」正常参与云同步；直播源与订阅列表仅存本机、不进云同步（iptv store 尚未接入 useSync）。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">支持范围</h3>
      <div class="set-hint">
        可导入：TVBox 配置（type 0 XML 采集 · type 1 JSON CMS · type 3 drpy 脚本源经本地引擎网关翻译，同步时自动拉起 · 直播 lives type 0 m3u/txt 清单）· LunaTV 站长配置（api_site 格式，明文 JSON 或 Base58 编码密文均可，全部映射为 JSON CMS 源）。<br>
        暂不支持：csp_ 系列 jar 爬虫源、需要网页嗅探的 type 3 源、type 4 源——同步时跳过并在结果明细里标注原因，绝不静默丢弃。
      </div>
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
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.webdav-form { display: flex; flex-direction: column; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.form-actions { display: flex; gap: 12px; margin-top: 4px; }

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
.magnet-source-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.tvbox-scope-row {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-top: 4px;
}
.tvbox-scope-label { font-size: 12px; color: var(--text-secondary); }
.tvbox-skip-list {
  margin-top: 4px;
  max-height: 180px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tvbox-skip-item {
  font-size: 12px;
  color: var(--text-muted);
  padding-left: 8px;
}
</style>
