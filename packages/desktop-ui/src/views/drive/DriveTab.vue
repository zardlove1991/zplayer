<script setup lang="ts">
// 网盘文件 tab：账号（safeStorage 加密存储）+ 目录浏览 + 搜索 + 播放直链注册。
// 播放交给父组件 LocalPlay 的 <video>（HLS 由父组件挂 hls.js），这里只产出代理地址。
// 视觉与 LocalPlay 本地/WebDAV 两栏同一套 token（深色面板 + accent 高亮）。
import { computed, onMounted, reactive, ref } from 'vue'
import { useDialog } from 'naive-ui'
import { FolderOutline, SearchOutline, VideocamOutline } from '@vicons/ionicons5'
import { getDriveProvider } from '@zplayer/shared/drive'
import type { DriveAccount, DriveEntry, DriveProviderId } from '@zplayer/shared/drive'
import { getDesktopPlatform } from '@/platform/current'
import type { DesktopDriveAccount } from '@/platform/types'
import { useDriveBrowser } from './useDriveBrowser'

const emit = defineEmits<{
  play: [{ label: string, url: string, resumeKey: string, kind: 'file' | 'hls' }]
}>()

// 当前只有一个 provider；扩展时这里换成下拉
const provider = getDriveProvider('quark')
const platform = getDesktopPlatform()
const bridge = platform.capabilities.drive ? platform.drive : undefined
const dialog = useDialog()

const accounts = ref<DesktopDriveAccount[]>([])
const activeId = ref('')
const active = computed(() => accounts.value.find(a => a.id === activeId.value) ?? null)
/** 供 provider 调用用的账号视图（字段与共享领域模型一致） */
const driveAccount = computed<DriveAccount | null>(() => active.value
  ? { id: active.value.id, provider: active.value.provider as DriveProviderId, name: active.value.name, credential: active.value.credential }
  : null)

const { entries, stack, pathLabel, loading, error, truncated, load, enter, up } = useDriveBrowser({
  provider,
  account: () => driveAccount.value,
})

const form = reactive({ name: '', credential: '' })
const adding = ref(false)
const hint = ref('')
const corrupted = ref(false) // 账号文件损坏 / 密钥链不可用，需用户确认后重建
const message = computed(() => hint.value || error.value)

const keyword = ref('')
const searchResults = ref<DriveEntry[]>([])
const searching = ref(false)
const searched = ref(false) // 只有真正提交搜索后才切到结果，输入过程中目录不消失
const shownEntries = computed(() => (searched.value ? searchResults.value : entries.value))

function fmtSize(size: number): string {
  if (!size) return ''
  if (size > 1024 ** 3) return `${(size / 1024 ** 3).toFixed(2)} GB`
  if (size > 1024 ** 2) return `${(size / 1024 ** 2).toFixed(1)} MB`
  return `${(size / 1024).toFixed(0)} KB`
}

async function refreshAccounts() {
  if (!bridge) return
  try {
    accounts.value = await bridge.listAccounts()
    corrupted.value = false
    if (!activeId.value && accounts.value.length) activeId.value = accounts.value[0].id
  }
  catch (err) {
    // 账号文件损坏 / 密钥链失效必须显式告诉用户，不能装作“还没有账号”
    accounts.value = []
    corrupted.value = true
    hint.value = err instanceof Error ? err.message : '读取网盘账号失败'
  }
}

async function resetAccounts() {
  if (!bridge) return
  const res = await bridge.resetAccounts()
  if (res.ok) {
    corrupted.value = false
    hint.value = ''
    await refreshAccounts()
  }
  else {
    hint.value = res.error || '重置失败'
  }
}

async function resetToRoot() {
  stack.value = [{ fileId: '0', name: '根目录' }]
  keyword.value = ''
  searchResults.value = []
  searched.value = false
  searching.value = false // 切账号时旧搜索的 finally 可能跳过复位（审查 F4）
  entries.value = [] // 立刻清旧条目，避免切账号期间上一账号的行仍可点
  await load()
}

async function selectAccount(id: string) {
  activeId.value = id
  hint.value = ''
  await resetToRoot()
}

async function addAccount() {
  if (!bridge || adding.value) return
  const credential = form.credential.trim()
  if (!credential) {
    hint.value = '请粘贴 Cookie'
    return
  }
  adding.value = true
  hint.value = ''
  try {
    const name = form.name.trim() || '夸克账号'
    // 先用列表接口验证 Cookie，避免把无效凭据加密存盘
    await provider.list({ id: 'probe', provider: 'quark', name, credential }, '0', { page: 1, pageSize: 1 })
    const saved = await bridge.saveAccount({ id: '', provider: 'quark', name, credential })
    if (!saved.ok || !saved.account) {
      hint.value = saved.error || '保存账号失败'
      return
    }
    form.name = ''
    form.credential = ''
    await refreshAccounts()
    await selectAccount(saved.account.id)
  }
  catch (err) {
    hint.value = err instanceof Error ? err.message : 'Cookie 验证失败'
  }
  finally {
    adding.value = false
  }
}

function confirmRemove(id: string) {
  const acc = accounts.value.find(a => a.id === id)
  dialog.warning({
    title: '删除账号',
    content: `确定删除「${acc?.name || id}」吗？保存的 Cookie 将被清除，需要重新粘贴才能恢复。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => removeAccount(id),
  })
}

async function removeAccount(id: string) {
  if (!bridge) return
  const res = await bridge.removeAccount(id)
  if (!res.ok) {
    hint.value = res.error || '删除账号失败'
    return
  }
  activeId.value = ''
  accounts.value = accounts.value.filter(a => a.id !== id)
  await refreshAccounts()
  if (activeId.value) await resetToRoot()
  else entries.value = []
}

async function runSearch() {
  const account = driveAccount.value
  const kw = keyword.value.trim()
  if (!account || !kw) return
  const searchAccId = account.id
  searching.value = true
  hint.value = ''
  try {
    const results = await provider.search(account, kw, { pageSize: 100 })
    if (driveAccount.value?.id !== searchAccId) return // 切走了，丢弃旧账号结果
    searchResults.value = results
    searched.value = true
  }
  catch (err) {
    if (driveAccount.value?.id !== searchAccId) return
    hint.value = err instanceof Error ? err.message : '搜索失败'
    searchResults.value = []
  }
  finally {
    if (driveAccount.value?.id === searchAccId) searching.value = false
  }
}

function clearSearch() {
  keyword.value = ''
  searchResults.value = []
  searched.value = false
  hint.value = ''
}

const PLAYABLE = /\.(mp4|m4v|webm|mov)$/i
const HLS = /\.m3u8$/i

async function playEntry(entry: DriveEntry) {
  const account = driveAccount.value
  if (!account || !bridge) return
  if (!PLAYABLE.test(entry.name) && !HLS.test(entry.name)) {
    hint.value = '浏览器不支持该封装（mkv/avi 等），请下载后播放'
    return
  }
  hint.value = ''
  try {
    const stream = await provider.resolveStream(account, entry.fileId)
    const registered = await bridge.registerStream({
      accountId: account.id,
      url: stream.url,
      headers: stream.headers,
      cookieHosts: stream.cookieHosts,
    })
    if (!registered.ok) {
      hint.value = registered.error
      return
    }
    emit('play', {
      label: `${active.value?.name || '网盘'} · ${entry.name}`,
      url: registered.mediaUrl,
      resumeKey: `drive:${account.id}:${entry.fileId}`,
      kind: HLS.test(entry.name) ? 'hls' : 'file',
    })
  }
  catch (err) {
    hint.value = err instanceof Error ? err.message : '取播放地址失败'
  }
}

function onEntryClick(entry: DriveEntry) {
  if (entry.type === 'folder') void enter(entry)
  else void playEntry(entry)
}

onMounted(async () => {
  await refreshAccounts()
  if (driveAccount.value) await load()
})
</script>

<template>
  <div class="drive-tab">
    <div v-if="!bridge" class="dt-empty">网盘播放需要桌面流服务，此版本暂未开放</div>
    <template v-else>
      <section class="dt-panel">
        <div class="dt-head">
          <strong class="dt-title">网盘账号</strong>
          <span v-if="accounts.length" class="dt-count">{{ accounts.length }}</span>
        </div>
        <div class="dt-form">
          <input v-model="form.name" class="dt-input" placeholder="名称（可选，如 夸克主号）">
          <textarea
            v-model="form.credential"
            class="dt-input dt-textarea"
            rows="3"
            placeholder="粘贴夸克 Cookie：__pus=…; __uid=…; __kps=…"
          />
          <div class="dt-form-actions">
            <button class="dt-btn dt-btn--primary" :disabled="adding" @click="addAccount">
              {{ adding ? '验证中…' : '验证并保存' }}
            </button>
          </div>
        </div>
        <div class="dt-hint">浏览器登录 pan.quark.cn → DevTools → Network → 任意请求的 Cookie 请求头。凭据由系统密钥链加密保存在本机。</div>

        <div v-if="accounts.length" class="dt-accounts">
          <button
            v-for="a in accounts"
            :key="a.id"
            class="dt-account"
            :class="{ active: activeId === a.id }"
            @click="selectAccount(a.id)"
          >
            <span class="dt-mark">{{ a.name.slice(0, 1).toUpperCase() }}</span>
            <span class="dt-account-name">{{ a.name }}</span>
          </button>
          <button v-if="activeId" class="dt-btn dt-btn--danger dt-btn--sm" @click="confirmRemove(activeId)">删除当前</button>
        </div>
      </section>

      <div v-if="message" class="dt-alert">{{ message }}</div>
      <button v-if="corrupted" class="dt-btn dt-btn--danger dt-btn--sm" @click="resetAccounts">
        清空损坏的账号文件并重新开始
      </button>

      <section v-if="accounts.length" class="dt-panel dt-browser">
        <div class="dt-nav">
          <button class="dt-btn dt-btn--ghost dt-btn--sm" :disabled="stack.length <= 1" @click="up()">上一级</button>
          <span class="dt-path">{{ pathLabel }}</span>
        </div>
        <div class="dt-search">
          <span class="dt-search-icon"><component :is="SearchOutline" /></span>
          <input v-model="keyword" class="dt-input dt-input--bare" placeholder="在网盘里搜索文件" @keyup.enter="runSearch">
          <button class="dt-btn dt-btn--ghost dt-btn--sm" :disabled="searching" @click="runSearch">{{ searching ? '搜索中…' : '搜索' }}</button>
          <button v-if="keyword || searchResults.length" class="dt-btn dt-btn--ghost dt-btn--sm" @click="clearSearch">退出搜索</button>
        </div>

        <div v-if="loading" class="dt-hint">读取中…</div>
        <div class="dt-list">
          <button v-for="e in shownEntries" :key="e.fileId" class="dt-row" @click="onEntryClick(e)">
            <span class="dt-thumb">
              <component :is="e.type === 'folder' ? FolderOutline : VideocamOutline" class="dt-thumb-icon" />
            </span>
            <span class="dt-row-info">
              <span class="dt-row-name" :title="e.name">{{ e.name }}</span>
              <span class="dt-row-meta">{{ e.type === 'folder' ? '文件夹' : fmtSize(e.size) }}</span>
            </span>
          </button>
          <div v-if="!shownEntries.length && !loading && !searching" class="dt-empty">
            {{ searched ? '没有匹配的文件' : '空目录' }}
          </div>
        </div>
        <div v-if="truncated" class="dt-hint">目录超过 100 项，仅显示前 100 项。请用搜索定位文件。</div>
        <div class="dt-hint">仅能直接播放 mp4 / webm / HLS；mkv/avi 等封装浏览器解不了，会提示下载后播放。</div>
      </section>
      <div v-else class="dt-empty dt-empty--page">添加一个网盘账号开始浏览</div>
    </template>
  </div>
</template>

<style scoped>
.drive-tab {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}

.dt-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
  overflow: hidden;
}
.dt-browser { flex: 1; }
.dt-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px 8px;
}
.dt-title { font-size: 13px; font-weight: 700; color: var(--text-primary); }
.dt-count {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent-text);
  font-size: 10px;
  font-weight: 600;
}

.dt-form { display: flex; flex-direction: column; gap: 8px; padding: 0 14px; }
.dt-input {
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-base);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
.dt-input:focus { border-color: var(--accent); }
.dt-input::placeholder { color: var(--text-muted); }
.dt-textarea { height: auto; padding: 8px 10px; resize: vertical; line-height: 1.5; }
.dt-input--bare { flex: 1; min-width: 0; height: 30px; border: none; background: transparent; padding: 0; }
.dt-form-actions { display: flex; justify-content: flex-end; }

.dt-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  border: none;
  border-radius: 9px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
}
.dt-btn:disabled { opacity: 0.5; cursor: default; }
.dt-btn--primary { background: var(--accent-gradient); color: #fff; }
.dt-btn--primary:hover:not(:disabled) { filter: brightness(1.08); }
.dt-btn--ghost { border: 1px solid var(--border); background: var(--bg-surface); color: var(--text-secondary); font-weight: 500; }
.dt-btn--ghost:hover:not(:disabled) { border-color: var(--border-hover); color: var(--text-primary); }
.dt-btn--danger { background: color-mix(in oklab, var(--danger) 10%, transparent); color: var(--danger); }
.dt-btn--sm { height: 28px; padding: 0 11px; font-size: 11px; }

.dt-hint { padding: 8px 14px 10px; font-size: 10.5px; line-height: 1.6; color: var(--text-muted); }
.dt-alert {
  padding: 9px 12px;
  border: 1px solid color-mix(in oklab, var(--danger) 24%, transparent);
  border-radius: 9px;
  background: color-mix(in oklab, var(--danger) 8%, transparent);
  color: var(--danger);
  font-size: 12px;
}
.dt-empty { padding: 28px 14px; text-align: center; font-size: 12px; color: var(--text-muted); }
.dt-empty--page {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 220px;
  border: 1px dashed var(--border-hover);
  border-radius: 12px;
  background: var(--bg-surface);
}

.dt-accounts { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 14px 12px; }
.dt-account {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 10px 5px 5px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-base);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.dt-account:hover { border-color: var(--border-hover); color: var(--text-primary); }
.dt-account.active { border-color: color-mix(in oklab, var(--accent) 45%, transparent); background: var(--accent-bg); color: var(--text-primary); }
.dt-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 10px;
  font-weight: 700;
}
.dt-account.active .dt-mark { background: var(--accent-gradient); color: #fff; }

.dt-nav { display: flex; align-items: center; gap: 10px; padding: 12px 14px 8px; }
.dt-path { font-size: 12px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dt-search {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  margin: 0 14px 8px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-base);
}
.dt-search-icon { display: inline-flex; width: 13px; height: 13px; color: var(--text-muted); flex-shrink: 0; }

.dt-list { display: flex; flex-direction: column; gap: 4px; min-height: 0; overflow-y: auto; padding: 2px 10px 8px; }
.dt-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  flex-shrink: 0;
}
.dt-row:hover { background: var(--bg-hover); }
.dt-thumb {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-muted);
  flex-shrink: 0;
}
.dt-thumb-icon { width: 16px; height: 16px; }
.dt-row-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.dt-row-name { font-size: 12px; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dt-row-meta { font-size: 10.5px; color: var(--text-muted); }
</style>