<script setup lang="ts">
// 网盘文件 tab：账号（safeStorage 加密存储）+ 目录浏览 + 搜索 + 播放直链注册。
// 播放交给父组件 LocalPlay 的 <video>（HLS 由父组件挂 hls.js），这里只产出代理地址。
import { computed, onMounted, reactive, ref } from 'vue'
import { NButton, NEmpty, NInput } from 'naive-ui'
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

const accounts = ref<DesktopDriveAccount[]>([])
const activeId = ref('')
const active = computed(() => accounts.value.find(a => a.id === activeId.value) ?? null)
/** 供 provider 调用用的账号视图（字段与共享领域模型一致） */
const driveAccount = computed<DriveAccount | null>(() => active.value
  ? { id: active.value.id, provider: active.value.provider as DriveProviderId, name: active.value.name, credential: active.value.credential }
  : null)

const { entries, stack, pathLabel, loading, error, load, enter, up } = useDriveBrowser({
  provider,
  account: () => driveAccount.value,
})

const form = reactive({ name: '', credential: '' })
const adding = ref(false)
const hint = ref('')
const message = computed(() => hint.value || error.value)

const keyword = ref('')
const searchResults = ref<DriveEntry[]>([])
const searching = ref(false)
const shownEntries = computed(() => (keyword.value.trim() ? searchResults.value : entries.value))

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
    if (!activeId.value && accounts.value.length) activeId.value = accounts.value[0].id
  }
  catch (err) {
    // 账号文件损坏 / 密钥链失效必须显式告诉用户，不能装作“还没有账号”
    accounts.value = []
    hint.value = err instanceof Error ? err.message : '读取网盘账号失败'
  }
}

async function resetToRoot() {
  stack.value = [{ fileId: '0', name: '根目录' }]
  keyword.value = ''
  searchResults.value = []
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

async function removeAccount(id: string) {
  if (!bridge) return
  await bridge.removeAccount(id)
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
  searching.value = true
  hint.value = ''
  try {
    searchResults.value = await provider.search(account, kw, { pageSize: 100 })
  }
  catch (err) {
    hint.value = err instanceof Error ? err.message : '搜索失败'
    searchResults.value = []
  }
  finally {
    searching.value = false
  }
}

function clearSearch() {
  keyword.value = ''
  searchResults.value = []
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
    const registered = await bridge.registerStream({ accountId: account.id, url: stream.url, headers: stream.headers })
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
    <div v-if="!bridge" class="set-hint">网盘播放需要桌面流服务，此版本暂未开放</div>
    <template v-else>
      <section class="setting-section">
        <h3 class="local-list-title">添加网盘账号</h3>
        <div class="dav-form">
          <n-input v-model:value="form.name" placeholder="名称（可选，如 夸克主号）" size="small" />
          <n-input
            v-model:value="form.credential"
            type="textarea"
            :rows="3"
            placeholder="粘贴夸克 Cookie：__pus=...; __uid=...; __kps=..."
            size="small"
          />
          <n-button type="primary" size="small" :loading="adding" @click="addAccount">验证并保存</n-button>
        </div>
        <div v-if="message" class="local-hint">{{ message }}</div>
        <div class="set-hint">浏览器登录 pan.quark.cn → DevTools → Network → 任意请求的 Cookie 请求头。凭据由系统密钥链加密保存在本机。</div>
      </section>

      <section v-if="accounts.length" class="setting-section">
        <h3 class="local-list-title">账号</h3>
        <div class="dav-account-row">
          <n-button
            v-for="a in accounts"
            :key="a.id"
            size="small"
            :type="activeId === a.id ? 'primary' : 'default'"
            @click="selectAccount(a.id)"
          >
            {{ a.name }}
          </n-button>
          <n-button v-if="activeId" size="small" type="error" ghost @click="removeAccount(activeId)">删除当前</n-button>
        </div>

        <div class="dav-nav">
          <n-button size="tiny" :disabled="stack.length <= 1" @click="up()">上一级</n-button>
          <span class="dav-path">{{ pathLabel }}</span>
        </div>

        <div class="dav-form drive-search">
          <n-input v-model:value="keyword" placeholder="在网盘里搜索文件" size="small" @keyup.enter="runSearch" />
          <n-button size="small" :loading="searching" @click="runSearch">搜索</n-button>
          <n-button v-if="keyword || searchResults.length" size="small" @click="clearSearch">退出搜索</n-button>
        </div>

        <div v-if="loading" class="local-hint">读取中…</div>
        <div class="local-list-section">
          <div v-for="e in shownEntries" :key="e.fileId" class="local-item" @click="onEntryClick(e)">
            <span class="local-item-name">{{ e.type === 'folder' ? '📁' : '🎬' }} {{ e.name }}</span>
            <span v-if="e.type === 'file'" class="local-item-size">{{ fmtSize(e.size) }}</span>
          </div>
          <n-empty
            v-if="!shownEntries.length && !loading && !searching"
            :description="keyword ? '没有匹配的文件' : '空目录'"
            size="small"
            class="local-empty"
          />
        </div>
        <div class="set-hint">仅能直接播放 mp4 / webm / HLS；mkv/avi 等封装浏览器解不了，会提示下载后播放。</div>
      </section>
      <n-empty v-else description="添加一个网盘账号开始浏览" class="local-empty" />
    </template>
  </div>
</template>

<style scoped>
.drive-search { flex-direction: row; align-items: center; max-width: 640px; margin-bottom: 12px; }
</style>