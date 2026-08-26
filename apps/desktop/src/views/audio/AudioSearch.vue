<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NIcon, NInput, NAlert } from 'naive-ui'
import { ArrowBackOutline, SearchOutline } from '@vicons/ionicons5'
import { useAudio } from '@zplayer/shared/audio'
import { showToast } from '@/uni-shim/ui'

defineOptions({ name: 'AudioSearch' })
const router = useRouter()
const audio = useAudio()

const keyword = ref('')
const rssInput = ref('')
const submitting = ref(false)

const lrtsHint = computed(() => '懒人听书搜索接口调研中（spec §1.3）。可直接输入 bookId 跳转：m.lrts.me/book/<bookId>')

function isValidBookId(s: string): boolean {
  return /^\d{4,}$/.test(s.trim())
}

async function onLrtsSubmit() {
  const kw = keyword.value.trim()
  if (!kw) return
  if (!isValidBookId(kw)) {
    showToast({ title: '请输入数字 bookId（从 m.lrts.me/book/<id> 复制）', icon: 'error' })
    return
  }
  // SSR fallback：把 bookId 当 show id 写入订阅（adapter.fetchShow 会拉 SSR HTML 拿元数据），
  // 然后跳详情页。
  submitting.value = true
  try {
    const show = await audio.subscribeShow(audio.lrtsId(kw))
    if (show) {
      router.push({ name: 'AudioShow', query: { id: show.id } })
    } else if (audio.lastError.value) {
      showToast({ title: audio.lastError.value, icon: 'error' })
    }
  }
  finally {
    submitting.value = false
  }
}

async function onRssSubmit() {
  const url = rssInput.value.trim()
  if (!url) return
  if (!/^https?:\/\//i.test(url)) {
    showToast({ title: 'RSS feedUrl 必须以 http(s) 开头', icon: 'error' })
    return
  }
  submitting.value = true
  try {
    const show = await audio.subscribeShow(audio.rssId(url))
    if (show) {
      showToast({ title: `已订阅：${show.title}`, icon: 'success' })
      router.push({ name: 'AudioShow', query: { id: show.id } })
    } else if (audio.lastError.value) {
      showToast({ title: audio.lastError.value, icon: 'error' })
    }
  }
  finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="audio-search main-content">
    <button class="back-btn" type="button" @click="router.back()" aria-label="返回">
      <n-icon size="16"><ArrowBackOutline /></n-icon>
      <span>返回</span>
    </button>

    <header class="page-header">
      <div class="page-header-copy">
        <span class="kicker">听</span>
        <span class="sep">·</span>
        <h1 class="page-title">搜索</h1>
      </div>
    </header>

    <n-alert type="info" :show-icon="false" class="lrts-hint">
      {{ lrtsHint }}
    </n-alert>

    <!-- 懒人听书：直接输入 bookId 跳转（SSR fallback） -->
    <section class="section">
      <div class="section-title">
        <span class="label">懒人听书</span>
        <span class="hint">输入 bookId 直跳</span>
      </div>
      <div class="search-bar">
        <n-input
          v-model:value="keyword"
          placeholder="例如 73463570"
          clearable
          @keydown.enter="onLrtsSubmit"
        >
          <template #prefix><n-icon><SearchOutline /></n-icon></template>
        </n-input>
        <n-button type="primary" :loading="submitting" @click="onLrtsSubmit">跳转</n-button>
      </div>
    </section>

    <!-- RSS 订阅（手填 feedUrl） -->
    <section class="section">
      <div class="section-title">
        <span class="label">RSS 订阅</span>
        <span class="hint">手填 feedUrl</span>
      </div>
      <div class="search-bar">
        <n-input
          v-model:value="rssInput"
          placeholder="https://example.com/podcast.xml"
          clearable
          @keydown.enter="onRssSubmit"
        >
          <template #prefix><n-icon><SearchOutline /></n-icon></template>
        </n-input>
        <n-button type="primary" :loading="submitting" @click="onRssSubmit">订阅</n-button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.audio-search { padding: 18px 24px 32px; max-width: 720px; margin: 0 auto; }

.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 14px;
  padding: 4px 8px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 12px;
  border-radius: var(--radius-xs);
  transition: color 0.12s, background 0.12s;
}
.back-btn:hover { color: var(--text-primary); background: var(--bg-hover); }

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
}
.page-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.kicker { font-size: 10px; font-weight: 700; color: var(--accent); text-transform: uppercase; }
.sep { font-size: 12px; color: var(--text-muted); }
.page-title { margin: 0; font-family: var(--font-display); font-size: 18px; font-weight: 600; color: var(--text-primary); }

.lrts-hint { margin-bottom: 24px; font-size: 12px; }

.section { margin-bottom: 24px; }
.section-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 12px;
}
.section-title .label { font-size: 14px; font-weight: 700; color: var(--text-primary); }
.section-title .hint { font-size: 11px; color: var(--text-muted); }

.search-bar {
  display: flex;
  gap: 8px;
}
.search-bar > :first-child { flex: 1; }
</style>