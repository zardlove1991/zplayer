<script setup lang="ts">
// 添加配置订阅卡（OD tvbox-import.html #add-subscription）：URL 壳（粘贴/清空/
// 内联校验）+ 可选名称 + 渐变 CTA + 多仓面板。输入态经 defineModel双向绑定，
// 父级添加成功后重置；校验/拉取/解析编排在 useTvboxImport。
import { ref } from 'vue'
import { NIcon, useMessage } from 'naive-ui'
import {
  AlertCircleOutline,
  ArrowForwardOutline,
  ClipboardOutline,
  CloseOutline,
  InformationCircleOutline,
  LinkOutline,
} from '@vicons/ionicons5'
import type { TvboxMultiRepoEntry } from '@zplayer/shared/tvbox'
import TvboxMultiRepo from './TvboxMultiRepo.vue'

defineOptions({ name: 'TvboxImportForm' })

defineProps<{
  busy: boolean
  error: string
  multiEntries: TvboxMultiRepoEntry[] | null
}>()

const emit = defineEmits<{
  submit: []
  multiAdd: [urls: string[]]
  multiCancel: []
  clearError: []
}>()

const url = defineModel<string>('url', { required: true })
const name = defineModel<string>('name', { required: true })

const message = useMessage()
const urlInput = ref<HTMLInputElement | null>(null)

function focusUrl() {
  urlInput.value?.focus()
}

async function pasteFromClipboard() {
  try {
    const text = (await navigator.clipboard.readText()).trim()
    if (!text) {
      message.info('剪贴板里没有文本')
      return
    }
    url.value = text
    emit('clearError')
    focusUrl()
  }
  catch {
    message.warning('剪贴板不可用，请手动粘贴')
    focusUrl()
  }
}

function clearUrl() {
  url.value = ''
  emit('clearError')
  focusUrl()
}

function onInput() {
  emit('clearError')
}

defineExpose({ focusUrl })
</script>

<template>
  <section class="panel import-card">
    <div class="card-title-row">
      <h2>添加配置订阅</h2>
      <span class="head-note">首次同步自动执行</span>
    </div>

    <form novalidate @submit.prevent="emit('submit')">
      <div class="field-label">
        <label class="name" for="tvbox-config-url">配置地址</label>
        <span class="fmt">TVBox JSON · LunaTV 配置 · 多仓 fast.json</span>
      </div>
      <div class="url-shell">
        <span class="lead"><n-icon :size="14"><LinkOutline /></n-icon></span>
        <input
          id="tvbox-config-url"
          ref="urlInput"
          v-model="url"
          type="url"
          inputmode="url"
          autocomplete="off"
          spellcheck="false"
          placeholder="https://…/config.json 或 LunaTV-config.txt"
          :aria-invalid="error ? 'true' : 'false'"
          @input="onInput"
        >
        <button class="paste-btn" type="button" title="从剪贴板粘贴" @click="pasteFromClipboard">
          <n-icon :size="12"><ClipboardOutline /></n-icon><span>粘贴</span>
        </button>
        <button v-if="url" class="clear-input" type="button" aria-label="清空配置地址" @click="clearUrl">
          <n-icon :size="12"><CloseOutline /></n-icon>
        </button>
      </div>
      <p v-if="error" class="field-error" role="alert">
        <n-icon :size="12"><AlertCircleOutline /></n-icon><span>{{ error }}</span>
      </p>

      <div class="form-row">
        <div class="name-field">
          <label for="tvbox-config-name">名称（可选）</label>
          <input
            id="tvbox-config-name"
            v-model="name"
            class="text-input"
            type="text"
            maxlength="40"
            autocomplete="off"
            placeholder="留空自动命名"
          >
        </div>
        <button class="rz-cta add-cta" type="submit" :disabled="busy">
          <span v-if="busy" class="spinner" aria-hidden="true"></span>
          <span>{{ busy ? '解析配置中…' : '添加并同步' }}</span>
          <n-icon v-if="!busy" :size="14"><ArrowForwardOutline /></n-icon>
        </button>
      </div>

      <p class="form-hint">
        <n-icon :size="13"><InformationCircleOutline /></n-icon>
        <span>地址由你自备，本应用不内置配置源。添加后自动执行首次同步，之后可随时手动重拉。</span>
      </p>
    </form>

    <TvboxMultiRepo
      v-if="multiEntries"
      :entries="multiEntries"
      @add="urls => emit('multiAdd', urls)"
      @cancel="emit('multiCancel')"
    />
  </section>
</template>

<style scoped>
.import-card { padding: 20px; }
.card-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
.card-title-row h2 { margin: 0; font-size: 15px; font-weight: 600; letter-spacing: -0.005em; }
.head-note {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--text-muted);
  white-space: nowrap;
}

.field-label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}
.field-label .name { font-size: 12px; color: var(--text-secondary); font-weight: 550; }
.field-label .fmt {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  letter-spacing: 0.02em;
  color: var(--text-muted);
}

.url-shell {
  height: 48px;
  padding: 0 8px 0 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--bg-base);
  border: 1px solid var(--border-hover);
  border-radius: var(--radius-md);
  transition: border-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out);
}
.url-shell:hover { border-color: var(--border-active); }
.url-shell:focus-within {
  border-color: color-mix(in oklab, var(--accent) 65%, transparent);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--accent) 17%, transparent);
}
.url-shell .lead { color: var(--text-muted); display: flex; }
.url-shell input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  background: transparent;
  outline: 0;
  font-family: var(--font-mono, monospace);
  font-size: 12.5px;
  color: var(--text-primary);
  letter-spacing: 0.01em;
}
.url-shell input::placeholder { color: var(--text-muted); opacity: 1; }
.url-shell input:focus-visible { outline: none; }

.paste-btn {
  height: 30px;
  padding: 0 10px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: color-mix(in oklab, var(--text-primary) 2.5%, transparent);
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
  flex: none;
  transition: background var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.paste-btn:hover {
  background: color-mix(in oklab, var(--text-primary) 6%, transparent);
  border-color: var(--border-hover);
  color: var(--text-primary);
}
.clear-input {
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  flex: none;
}
.clear-input:hover { background: color-mix(in oklab, var(--text-primary) 6%, transparent); color: var(--text-primary); }

.field-error {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 8px 0 0;
  font-size: 11.5px;
  color: var(--danger);
}

.form-row { display: flex; align-items: flex-end; gap: 12px; margin-top: 16px; }
.name-field { flex: 1; min-width: 0; }
.name-field label { display: block; font-size: 11px; color: var(--text-muted); margin-bottom: 6px; }
.text-input {
  width: 100%;
  height: 40px;
  padding: 0 12px;
  background: var(--bg-base);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 12.5px;
  outline: 0;
  transition: border-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out);
}
.text-input::placeholder { color: var(--text-muted); opacity: 1; }
.text-input:focus {
  border-color: color-mix(in oklab, var(--accent) 55%, transparent);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--accent) 14%, transparent);
}

.add-cta { height: 40px; min-width: 146px; font-size: 12.5px; letter-spacing: 0.01em; }
.add-cta:active { transform: translateY(1px); }

.spinner {
  width: 14px;
  height: 14px;
  border: 1.5px solid color-mix(in oklab, var(--on-primary, #fff) 28%, transparent);
  border-top-color: var(--on-primary, #fff);
  border-radius: 50%;
  animation: tvbox-spin 0.8s linear infinite;
}
@keyframes tvbox-spin { to { transform: rotate(360deg); } }

.form-hint {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 12px 0 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-muted);
}
.form-hint .n-icon { margin-top: 2px; flex: none; }

@media (max-width: 720px) {
  .import-card { padding: 16px; }
  .card-title-row { align-items: flex-start; flex-direction: column; gap: 4px; }
  .head-note { white-space: normal; }
  .form-row { flex-direction: column; align-items: stretch; }
  .add-cta { width: 100%; }
  .paste-btn span { display: none; }
  .paste-btn { padding: 0 8px; }
}
</style>