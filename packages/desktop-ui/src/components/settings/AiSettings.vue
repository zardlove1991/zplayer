<!-- AI 助手 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运）。
     原「进入 AI 面板自动拉模型列表」的 watch(activeSection) 由 onActivated 等价承接：
     首次进入 / 从其他 section 或其他页面（KeepAlive）回到本面板时各拉一次（失败静默走预设兜底）。
     表单实时值经 aiChange 上报给 Settings.vue（config-qr 二维码序列化消费）。 -->
<script setup lang="ts">
import { computed, ref, watch, onActivated } from 'vue'
import { NButton, NInput, NSelect, NSwitch, useMessage } from 'naive-ui'
import { useSettingStore } from '@zplayer/shared/video'
import { useAiStore, AI_PRESETS } from '@zplayer/shared/ai'
import { getDesktopPlatform } from '@/platform/current'
import type { AiTransferInput } from './config-transfer'

defineOptions({ name: 'AiSettings' })

const emit = defineEmits<{ aiChange: [snapshot: AiTransferInput] }>()

const message = useMessage()
const settingStore = useSettingStore()
const aiStore = useAiStore()

const aiPresetId = ref(aiStore.presetId)
const aiBaseURL = ref(aiStore.baseURL)
const aiModel = ref(aiStore.model)
const aiApiKey = ref(aiStore.apiKey)

function onSelectAIPreset(id: string) {
  aiStore.applyPreset(id)
  aiBaseURL.value = aiStore.baseURL
  aiModel.value = aiStore.model
  fetchAiModels()
}

// 模型列表自动获取：选中服务商 / 改完 baseURL 后拉 {baseURL}/models（OpenAI 兼容约定），
// 拉到列表时「模型 ID」变可搜索下拉（tag 模式仍可手输）；网关不支持 /models 时
// 静默回退手输，不打扰。请求走主进程 zplayer:fetch 转发，绕开 CORS。
const aiModelOptions = ref<string[]>([])
const aiModelsLoading = ref(false)

async function fetchAiModels() {
  const baseURL = aiBaseURL.value.trim().replace(/\/+$/, '')
  if (!baseURL || aiModelsLoading.value) return
  aiModelsLoading.value = true
  try {
    const key = aiApiKey.value.trim()
    const res = await getDesktopPlatform().legacy.invoke<any>('zplayer:fetch', {
      url: `${baseURL}/models`,
      method: 'GET',
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      timeout: 15000,
    })
    if (!res || res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTTP ${res?.statusCode}`)
    const raw = Array.isArray(res.data?.data) ? res.data.data : []
    aiModelOptions.value = raw
      .map((m: any) => (typeof m === 'string' ? m : m?.id))
      .filter((id: unknown) => typeof id === 'string' && !!id.trim())
      .sort((a: string, b: string) => a.localeCompare(b))
  }
  catch {
    aiModelOptions.value = []
  }
  finally {
    aiModelsLoading.value = false
  }
}

// 下拉选项：拉到的服务商模型列表优先；没拉到（网关不支持 / 未进过面板）时用内置预设的
// 模型 ID 兜底，「模型 ID」始终是可搜索下拉；当前配置的模型不在选项里时补最前保证显示不丢。
const aiModelSelectOptions = computed(() => {
  const ids = aiModelOptions.value.length ? aiModelOptions.value : AI_PRESETS.map(p => p.model)
  const seen = new Set<string>()
  const opts: { label: string, value: string }[] = []
  const push = (id: string) => {
    if (id && !seen.has(id)) { seen.add(id); opts.push({ label: id, value: id }) }
  }
  push(aiModel.value)
  for (const id of ids) push(id)
  return opts
})

function saveAIConfig() {
  aiStore.setConfig({ baseURL: aiBaseURL.value, model: aiModel.value, apiKey: aiApiKey.value })
  message.success('AI 配置已保存')
}

function onTogglePet(enabled: boolean) {
  // P5.1 审核 P1：双条件（与 createDesktopApp 启动臂统一）——单条件在 Tauri 下开关死
  if (!(getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow)) return
  // 关闭即销毁（批次 3）：只 hide 的话窗口进程仍在；开启经 pet-window:show 自动重建
  getDesktopPlatform().legacy.invoke(enabled ? 'pet-window:show' : 'pet-window:close')
}

onActivated(() => {
  // 进入 AI 设置面板时自动拉取一次模型列表（immediate 深链 ?section=ai 场景由首次挂载覆盖）
  fetchAiModels()
})

watch([aiPresetId, aiBaseURL, aiModel, aiApiKey], () => {
  emit('aiChange', {
    presetId: aiPresetId.value,
    baseURL: aiBaseURL.value,
    model: aiModel.value,
    apiKey: aiApiKey.value,
  })
}, { immediate: true })
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">AI 助手</h2>

    <section class="setting-section">
      <h3 class="section-title">桌面宠物</h3>
      <div class="set-row">
        <span class="set-text">启用 Z宝 桌面宠物</span>
        <n-switch v-model:value="settingStore.petEnabled" @update:value="onTogglePet" />
      </div>
      <div class="set-hint">关闭后桌面上不再显示 Z宝 悬浮窗，可在托盘菜单或此处重新开启。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">服务商</h3>
      <div class="set-row">
        <span class="set-text">选择预设（可手动修改下方地址与模型）</span>
        <n-select
          :value="aiPresetId"
          :options="AI_PRESETS.map(p => ({ label: p.name, value: p.id }))"
          style="width: 220px"
          @update:value="onSelectAIPreset"
        />
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">接口配置</h3>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">接口地址（baseURL）</label>
          <n-input v-model:value="aiBaseURL" placeholder="https://opencode.ai/zen/go/v1" @blur="fetchAiModels" />
        </div>
        <div class="form-row">
          <label class="form-label">
            模型 ID
            <n-button size="tiny" quaternary :loading="aiModelsLoading" title="从服务商拉取可用模型列表" @click.prevent="fetchAiModels">获取列表</n-button>
          </label>
          <n-select
            v-model:value="aiModel"
            :options="aiModelSelectOptions"
            filterable
            tag
            placeholder="选择或输入模型 ID"
          />
        </div>
        <div class="form-row">
          <label class="form-label">API Key</label>
          <n-input v-model:value="aiApiKey" type="password" show-password-on="click" placeholder="sk-..." />
        </div>
        <div class="form-actions">
          <n-button type="primary" @click="saveAIConfig">保存配置</n-button>
        </div>
      </div>
      <div class="set-hint">进入本页会自动拉取当前服务商的模型列表（OpenAI 兼容 /models 接口）；列表外的新模型直接键入即可。</div>
      <div class="set-hint">OpenCode Go 套餐：在 https://opencode.ai/auth 获取 Key，模型 deepseek-v4-flash，套餐内计费。</div>
      <div class="set-hint">智谱开放平台：在 https://bigmodel.cn/usercenter/proj-mgmt/apikeys 注册获取 Key，glm-4.7-flash / glm-4.6v-flash 均免费。</div>
      <div class="set-hint">识图（播放器截图识别）与 AI 助手用同一份模型配置，需模型支持图片输入（智谱 glm-4.6v-flash / glm-5.3-flash、通义 qwen-vl-plus 等）；DeepSeek 等纯文本模型识图会失败。</div>
      <div class="set-hint">本地 Ollama（http://localhost:11434/v1）可留空 Key。</div>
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
</style>
