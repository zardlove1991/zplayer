<script setup lang="ts">
// 扫码分享管理面板：当前活跃分享列表（标题/类型/时间）+ 一键失效 + 复制链接。
// 数据面在 electron/share-server.js（/api/shares 语义经两个 IPC 通道透出）。
import { onActivated, ref } from 'vue'
import { NButton, NEmpty, NIcon, useMessage } from 'naive-ui'
import { CopyOutline, TrashOutline } from '@vicons/ionicons5'
import { getDesktopPlatform } from '@/platform/current'

interface ShareItem {
  id: string
  kind: string
  title: string
  createdAt: number
  url: string
}

const KIND_LABEL: Record<string, string> = { video: '视频', music: '音乐', novel: '小说', comic: '漫画' }

const message = useMessage()
const items = ref<ShareItem[]>([])
const loading = ref(false)
const revokingId = ref('')

async function load() {
  loading.value = true
  try {
    // zplayer:share:list 返回裸数组 ShareItem[]（main.js 侧无信封包装）
    const res = (await getDesktopPlatform().legacy.invoke('zplayer:share:list')) as ShareItem[] | undefined
    items.value = Array.isArray(res) ? res : []
  }
  catch { items.value = [] }
  finally { loading.value = false }
}

function fmtTime(ts: number) {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function revoke(item: ShareItem) {
  revokingId.value = item.id
  try {
    await getDesktopPlatform().legacy.invoke('zplayer:share:revoke', { id: item.id })
    message.success(`已失效「${item.title}」，扫码将提示分享过期`)
    await load()
  }
  catch (e: any) {
    message.error(`失效失败：${e?.message || '未知原因'}`)
  }
  finally { revokingId.value = '' }
}

async function copyLink(item: ShareItem) {
  try {
    await navigator.clipboard.writeText(item.url)
    message.success('链接已复制（同一 Wi-Fi 内可直接打开）')
  }
  catch { message.error('复制失败') }
}

// KeepAlive 缓存下每次进入刷新（share 随时可能在别处生成/淘汰）
onActivated(load)
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">扫码分享</h2>
    <p class="share-desc">
      电脑生成的分享海报（局域网选集页）显示在这里；最多同时 8 个，超出自动淘汰最旧的。
      手机与电脑需在同一 Wi-Fi。
    </p>
    <n-empty v-if="!loading && !items.length" description="暂无活跃分享" size="small" class="share-empty">
      <template #extra>
        <span class="share-empty-hint">在视频 / 音乐 / 小说 / 漫画的卡片或播放页点「分享」生成后，会显示在这里</span>
      </template>
    </n-empty>
    <div v-else class="share-list">
      <div v-for="item in items" :key="item.id" class="share-item">
        <div class="share-info">
          <div class="share-title">
            <span class="share-kind">{{ KIND_LABEL[item.kind] || item.kind }}</span>
            {{ item.title || '未命名' }}
          </div>
          <div class="share-meta">{{ fmtTime(item.createdAt) }} · {{ item.id }}</div>
        </div>
        <div class="share-actions">
          <n-button size="tiny" quaternary @click="copyLink(item)">
            <template #icon><n-icon><CopyOutline /></n-icon></template>
            复制链接
          </n-button>
          <n-button size="tiny" quaternary type="error" :loading="revokingId === item.id" @click="revoke(item)">
            <template #icon><n-icon><TrashOutline /></n-icon></template>
            失效
          </n-button>
        </div>
      </div>
    </div>
    <div class="share-foot">
      <n-button size="small" :loading="loading" @click="load">刷新列表</n-button>
    </div>
  </div>
</template>

<style scoped>
/* 面板骨架：与其它 19 个 settings/<名字>Settings.vue 一致自带一份
   （Settings.vue 的 scoped 骨架只透到子组件根节点，管不到这里的 h2.panel-title） */
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }
.share-desc { font-size: 12.5px; line-height: 1.7; color: var(--text-secondary); margin: -18px 0 16px; }
.share-empty { margin: 24px 0; }
.share-empty-hint { font-size: 12px; color: var(--text-muted); }
.share-list { display: flex; flex-direction: column; gap: 10px; }
.share-item {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 14px; border: 1px solid var(--border); border-radius: 10px;
  background: var(--bg-surface);
}
.share-info { min-width: 0; flex: 1; }
.share-title { font-size: 13.5px; font-weight: 600; color: var(--text-primary); display: flex; align-items: center; gap: 8px; min-width: 0; }
.share-kind {
  flex-shrink: 0; font-size: 10.5px; font-weight: 500; padding: 1px 7px; border-radius: 999px;
  background: color-mix(in oklab, var(--accent) 18%, transparent); color: var(--accent);
}
.share-meta { font-size: 11px; color: var(--text-muted); margin-top: 3px; }
.share-actions { display: flex; gap: 4px; flex-shrink: 0; }
.share-foot { margin-top: 16px; }
</style>
