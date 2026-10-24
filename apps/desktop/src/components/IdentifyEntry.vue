<!-- 本地截图识别入口（批次 I 形态 1）：顶栏按钮 → 文件选择 → 复用批次 G 识别层。
     识别逻辑唯一在 useFrameIdentify/composables；此组件只做入口与结果弹层。
     形态 2（Ctrl+V 剪贴板）后置。 -->
<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useFrameIdentify, identifySearchQuery } from '@/composables/useFrameIdentify'

defineOptions({ name: 'IdentifyEntry' })

const router = useRouter()
const identify = useFrameIdentify()
const fileInput = ref<HTMLInputElement | null>(null)
const previewUrl = ref('')
const show = ref(false)

function pick(): void {
  fileInput.value?.click()
}

/** 文件/剪贴板共用识别入口（形态 1 + 形态 2）。覆盖前先 revoke 旧 objectURL——
 *  不关弹层连续识别两次会泄漏一个 Blob URL（审核修） */
async function runFile(file: File): Promise<void> {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  show.value = true
  previewUrl.value = URL.createObjectURL(file)
  await identify.identify(new Uint8Array(await file.arrayBuffer()))
}

async function onFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // 同文件可重复选
  if (file) await runFile(file)
}

/** 形态 2：全局 Ctrl+V——剪贴板是图片才拦截（文本粘贴/输入框粘贴不受影响） */
function onPaste(e: ClipboardEvent): void {
  const item = Array.from(e.clipboardData?.items ?? []).find(i => i.type.startsWith('image/'))
  const file = item?.getAsFile()
  if (!file) return
  e.preventDefault()
  void runFile(file)
}

onMounted(() => window.addEventListener('paste', onPaste))
onUnmounted(() => window.removeEventListener('paste', onPaste))

function close(): void {
  show.value = false
  identify.reset()
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
}

function searchInApp(title: string): void {
  close()
  router.push({ path: '/search', query: { q: identifySearchQuery(title) } })
}
</script>

<template>
  <button class="tb-icon-btn" title="识别本地截图（或直接 Ctrl+V 粘贴图片；日本动画走 trace.moe，国产/通用走 AI 视觉与 Google Vision，后者需在设置中配置）" @click="pick">
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
      <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /><path d="M11 8v6M8 11h6" />
    </svg>
  </button>
  <input ref="fileInput" type="file" accept="image/*" style="display: none" @change="onFile">

  <Teleport to="body">
    <div v-if="show" class="idg-mask" @click.self="close">
      <div class="idg-card">
        <div class="idg-head">
          <span class="idg-title">{{ identify.identifying.value ? '识别中…' : '截图识别' }}</span>
          <button class="idg-close" @click="close">关闭</button>
        </div>
        <div class="idg-preview"><img v-if="previewUrl" :src="previewUrl" alt="待识别图片"></div>
        <div class="idg-body">
          <div v-for="g in identify.groups.value" :key="g.provider" class="idg-group">
            <div class="idg-group-label">{{ g.label }}<span v-if="g.error" class="idg-err"> {{ g.error }}</span></div>
            <div v-for="(r, i) in g.results" :key="i" class="idg-row">
              <img v-if="r.imageUrl" class="idg-thumb" :src="r.imageUrl" alt="" referrerpolicy="no-referrer">
              <div class="idg-info">
                <div class="idg-name">{{ r.title }}</div>
                <div v-if="r.subtitle" class="idg-sub">{{ r.subtitle }}</div>
              </div>
              <button class="idg-btn" @click="searchInApp(r.title)">搜索</button>
              <a v-if="r.webUrl" class="idg-btn idg-link" :href="r.webUrl" target="_blank" rel="noopener">打开</a>
            </div>
            <div v-if="!g.results.length && !g.error" class="idg-sub">无结果</div>
          </div>
          <div v-if="identify.identifyError.value" class="idg-sub">{{ identify.identifyError.value }}</div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tb-icon-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; border: none; border-radius: 6px;
  background: transparent; color: var(--text-secondary, #999); cursor: pointer;
}
.tb-icon-btn:hover { background: var(--bg-hover, rgba(255,255,255,0.08)); color: var(--accent, #7c6ff0); }

.idg-mask { position: fixed; inset: 0; z-index: 1000; background: rgba(0,0,0,0.55); display: flex; align-items: center; justify-content: center; }
.idg-card { width: min(460px, 92vw); max-height: 80vh; display: flex; flex-direction: column; border-radius: 12px; background: var(--bg-card, #1e1e22); padding: 16px; }
.idg-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.idg-title { font-size: 14px; }
.idg-close { border: none; background: transparent; color: var(--text-secondary, #999); cursor: pointer; font-size: 12px; }
.idg-close:hover { color: var(--accent, #7c6ff0); }
.idg-preview { margin-bottom: 12px; text-align: center; }
.idg-preview img { max-width: 100%; max-height: 180px; border-radius: 8px; }
.idg-body { overflow-y: auto; }
.idg-group + .idg-group { margin-top: 10px; }
.idg-group-label { font-size: 11px; color: var(--text-secondary, #888); margin-bottom: 4px; }
.idg-err { color: #e5484d; }
.idg-row { display: flex; align-items: center; gap: 8px; padding: 4px 0; }
.idg-thumb { width: 40px; height: 24px; object-fit: cover; border-radius: 3px; flex: none; }
.idg-info { flex: 1; min-width: 0; }
.idg-name { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.idg-sub { font-size: 11px; color: var(--text-secondary, #888); }
.idg-btn { font-size: 11px; padding: 3px 10px; border-radius: 999px; border: 1px solid var(--border-color, #3a3a3a); background: transparent; color: inherit; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; flex: none; }
.idg-btn:hover { border-color: var(--accent, #7c6ff0); color: var(--accent, #7c6ff0); }
</style>
