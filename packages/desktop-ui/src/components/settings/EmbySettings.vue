<!-- Emby / Jellyfin section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { reactive, ref } from 'vue'
import { NButton, NEmpty, NInput, NTag, useMessage } from 'naive-ui'
import { useEmbyStore, useEmbyServers } from '@zplayer/shared/emby'

defineOptions({ name: 'EmbySettings' })

const message = useMessage()

// === Emby/Jellyfin 服务器管理（凭据仅存本机；emby Site 自动生成进源管理） ===
const embyStore = useEmbyStore()
const { addAndLogin: embyAddAndLogin, relogin: embyRelogin, removeServerWithSite: embyRemoveWithSite } = useEmbyServers()
const embyForm = reactive({ name: '', baseUrl: '', username: '', password: '' })
const embyAdding = ref(false)
const embyAddHint = ref('')
const embyReloginId = ref('')
const embyReloginPassword = ref('')
const embyRemoveArmed = ref('')

async function addEmbyServer() {
  if (!embyForm.baseUrl.trim() || !embyForm.username.trim() || embyAdding.value) return
  embyAdding.value = true
  embyAddHint.value = ''
  try {
    const server = await embyAddAndLogin({
      name: embyForm.name,
      baseUrl: embyForm.baseUrl,
      username: embyForm.username,
      password: embyForm.password,
    })
    message.success(`已连接「${server.name}」并生成媒体源，可在源管理中查看`)
    embyForm.name = ''
    embyForm.baseUrl = ''
    embyForm.username = ''
    embyForm.password = ''
  }
  catch (err) {
    embyAddHint.value = err instanceof Error ? err.message : '连接失败'
  }
  finally {
    embyAdding.value = false
  }
}

async function reloginEmby(id: string) {
  if (!embyReloginPassword.value) {
    message.warning('请先输入密码')
    return
  }
  try {
    await embyRelogin(id, embyReloginPassword.value)
    message.success('已重新登录')
    embyReloginId.value = ''
    embyReloginPassword.value = ''
  }
  catch (err) {
    message.error(err instanceof Error ? err.message : '登录失败')
  }
}

function onRemoveEmby(id: string) {
  if (embyRemoveArmed.value !== id) {
    embyRemoveArmed.value = id
    return
  }
  embyRemoveArmed.value = ''
  embyRemoveWithSite(id)
  message.success('已移除服务器及对应媒体源')
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">Emby / Jellyfin</h2>

    <section class="setting-section">
      <h3 class="section-title">添加服务器</h3>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">名称（可选）</label>
          <n-input v-model:value="embyForm.name" placeholder="我的 Emby" />
        </div>
        <div class="form-row">
          <label class="form-label">服务器地址</label>
          <n-input v-model:value="embyForm.baseUrl" placeholder="https://emby.example.com:8096" @blur="embyForm.baseUrl = embyForm.baseUrl.trim()" />
        </div>
        <div class="form-row">
          <label class="form-label">用户名</label>
          <n-input v-model:value="embyForm.username" />
        </div>
        <div class="form-row">
          <label class="form-label">密码</label>
          <n-input v-model:value="embyForm.password" type="password" show-password-on="click" />
        </div>
        <div class="form-actions">
          <n-button type="primary" :loading="embyAdding" @click="addEmbyServer">连接并登录</n-button>
        </div>
      </div>
      <div v-if="embyAddHint" class="set-hint">{{ embyAddHint }}</div>
      <div class="set-hint">支持 Emby 与 Jellyfin。连接成功后自动生成媒体源（源管理中可见），可浏览媒体库、搜索与直连播放。凭据仅存本机、不进云同步。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">服务器列表（{{ embyStore.servers.length }}）</h3>
      <n-empty v-if="!embyStore.servers.length" description="暂无服务器，粘贴上方地址添加" />
      <div v-for="server in embyStore.servers" :key="server.id" class="magnet-source-row">
        <div class="magnet-source-info">
          <div class="magnet-source-name">
            {{ server.name }}
            <n-tag size="tiny" round :bordered="false" :type="server.accessToken ? 'success' : 'warning'">
              {{ server.accessToken ? '已登录' : '未登录' }}
            </n-tag>
          </div>
          <div class="magnet-source-url" :title="server.baseUrl">{{ server.baseUrl }} · {{ server.username }}</div>
        </div>
        <div class="magnet-source-actions">
          <n-button v-if="server.accessToken" size="tiny" @click="embyReloginId = embyReloginId === server.id ? '' : server.id">
            {{ embyReloginId === server.id ? '取消' : '重新登录' }}
          </n-button>
          <n-button v-else size="tiny" type="warning" @click="embyReloginId = embyReloginId === server.id ? '' : server.id">
            {{ embyReloginId === server.id ? '取消' : '登录' }}
          </n-button>
          <n-button size="tiny" quaternary type="error" @click="embyRemoveArmed = embyRemoveArmed === server.id ? '' : server.id">
            {{ embyRemoveArmed === server.id ? '确认移除' : '移除' }}
          </n-button>
        </div>
        <div v-if="embyReloginId === server.id" class="tvbox-scope-row" style="width: 100%;">
          <n-input v-model:value="embyReloginPassword" type="password" placeholder="密码" size="small" style="flex: 1;" show-password-on="click" />
          <n-button size="tiny" type="primary" @click="reloginEmby(server.id)">登录</n-button>
        </div>
      </div>
      <div class="set-hint">登录失效（服务器改密/令牌过期）时源会提示重新登录；移除服务器会连带移除源管理中的对应媒体源。</div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }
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
.magnet-source-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.tvbox-scope-row {
  display: flex;
  gap: 14px;
  margin-top: 4px;
}
</style>
