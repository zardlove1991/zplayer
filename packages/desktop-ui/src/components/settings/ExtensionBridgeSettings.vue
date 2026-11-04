<script setup lang="ts">
// 浏览器插件源同步桥面板：桥服务状态（运行端口/已缓存源数）+ 源清单复制（剪贴板兜底）。
// 数据面在 electron/extension-bridge-service.js；源的增删改在「源管理」，本面板不提供编辑面。
// 剪贴板通道：桥服务带 PNA 同意头后 Chrome 155/156 实测可通（win-cdp-sync-probe.mts 验证）；
// 复制 JSON → 插件源管理粘贴导入是个别浏览器版本拦本机访问时的等价兜底（插件 parsePastedJson
// 吃 zplayer 数组格式）。「已共享源数」是推送链路的可见性锚点：源管理有源而这里 0 = 推送断。
import { onActivated, ref } from 'vue'
import { NButton, useMessage } from 'naive-ui'
import { useSiteStore } from '@zplayer/shared/video'
import { getDesktopPlatform } from '@/platform/current'

interface BridgeStatus {
  running: boolean
  url: string
  sites: number
}

const message = useMessage()
const siteStore = useSiteStore()
const status = ref<BridgeStatus | null>(null)
const loading = ref(false)
const copiedCount = ref(0)

async function load() {
  loading.value = true
  try {
    const res = (await getDesktopPlatform().legacy.invoke('zplayer:ext-bridge:status')) as BridgeStatus | undefined
    status.value = res || { running: false, url: '', sites: 0 }
  }
  catch {
    status.value = { running: false, url: '', sites: 0 }
  }
  finally {
    loading.value = false
  }
}

/** 导出给插件的源清单：过滤 emby（凭据只在桌面端）与非 http(s)（插件校验也过不了） */
function exportableSites() {
  return siteStore.sites.filter(s =>
    s.type !== 'emby' && /^https?:\/\//i.test((s.url || '').trim()),
  )
}

async function copySitesJson() {
  const list = exportableSites()
  if (!list.length) {
    message.warning('没有可复制的源（Emby 源与非 http(s) 源不导出）')
    return
  }
  const payload = JSON.stringify(list.map(s => ({
    name: s.name, url: s.url, type: s.type, enabled: s.enabled !== false, ...(s.ext !== undefined ? { ext: s.ext } : {}),
  })))
  try {
    await navigator.clipboard.writeText(payload)
    copiedCount.value = list.length
    message.success(`已复制 ${list.length} 个源的 JSON——到插件「源管理 → JSON 配置导入」粘贴导入`)
  }
  catch {
    message.error('复制失败（剪贴板不可用）')
  }
}

onActivated(load)
load()
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">浏览器插件</h2>
    <p class="bridge-desc">
      zplayer 浏览器插件的「同步桌面源」走本机通道（仅 127.0.0.1、只读）。桌面端需运行中；
      若插件侧同步仍不成功（个别浏览器版本的本机访问限制），用「复制源清单」到插件
      「源管理 → JSON 配置导入」粘贴导入，效果等同。
    </p>
    <div class="bridge-status">
      <template v-if="status">
        <div class="bridge-row">
          <span class="bridge-label">服务状态</span>
          <span :class="status.running ? 'bridge-ok' : 'bridge-off'">
            {{ status.running ? '运行中' : '未运行' }}
          </span>
        </div>
        <div v-if="status.running && status.url" class="bridge-row">
          <span class="bridge-label">本机地址</span>
          <code>{{ status.url }}</code>
        </div>
        <div class="bridge-row">
          <span class="bridge-label">已共享源数</span>
          <span>{{ status.sites }}</span>
        </div>
        <p v-if="status.running && status.sites === 0" class="bridge-hint">
          已共享源数为 0：若「源管理」里明明有源，说明渲染层推送未生效（重启桌面端可复推）。
        </p>
      </template>
      <p class="bridge-hint">drpy 类源依赖桌面端运行中的本地网关，桌面端关闭后这类源在插件里会静默失败。</p>
    </div>
    <div class="bridge-foot">
      <n-button size="small" type="primary" @click="copySitesJson">
        复制源清单（{{ exportableSites().length }} 个源，粘贴进插件导入）
      </n-button>
      <n-button size="small" :loading="loading" @click="load">刷新状态</n-button>
    </div>
  </div>
</template>

<style scoped>
/* 面板骨架：与其它 settings/<名字>Settings.vue 一致自带一份
   （Settings.vue 的 scoped 骨架只透到子组件根节点，管不到这里的 h2.panel-title） */
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }
.bridge-desc { font-size: 12.5px; line-height: 1.7; color: var(--text-secondary); margin: -18px 0 16px; }
.bridge-status {
  display: flex; flex-direction: column; gap: 10px; padding: 12px 14px;
  border: 1px solid var(--border); border-radius: 10px; background: var(--bg-surface);
}
.bridge-row { display: flex; align-items: center; gap: 12px; font-size: 13px; color: var(--text-primary); }
.bridge-label { flex-shrink: 0; width: 76px; font-size: 11px; color: var(--text-muted); }
.bridge-ok { color: #34c759; font-weight: 600; }
.bridge-off { color: var(--text-muted); }
.bridge-hint { font-size: 11.5px; line-height: 1.6; color: var(--text-muted); margin: 0; }
.bridge-foot { margin-top: 16px; display: flex; gap: 8px; }
</style>
