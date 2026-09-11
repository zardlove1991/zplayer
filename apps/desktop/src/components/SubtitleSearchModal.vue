<script setup lang="ts">
// 在线字幕搜索弹窗（Naive UI）。只有已配置 key 的源出现在列表里；空态诚实提示。
// 网络错/鉴权错直接报错不落缓存（负缓存策略在 provider 内部）。
import { computed, onMounted, ref } from 'vue'
import { NButton, NEmpty, NInput, NModal, NSelect, NSpin } from 'naive-ui'
import { searchableProviders, type SubtitleItem, type SubtitleProvider } from '../subtitle/providers'
import type { SubtitleFile } from '../subtitle/providers/types'

const props = defineProps<{
  filmName: string
  episodeNumber: number
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'load', files: SubtitleFile[]): void
}>()

const providers = ref<SubtitleProvider[]>([])
const providerId = ref<string>('')
const keyword = ref(props.filmName)
const loading = ref(false)
const error = ref('')
const items = ref<SubtitleItem[]>([])
const downloadingId = ref<string | null>(null)

const providerOptions = computed(() =>
  providers.value.map(p => ({ label: p.label, value: p.id })),
)
const activeProvider = computed(() => providers.value.find(p => p.id === providerId.value) ?? null)

onMounted(() => {
  providers.value = searchableProviders()
  providerId.value = providers.value[0]?.id ?? ''
  if (providers.value.length === 0) error.value = '没有可用在线源：请在 设置 → 播放 中填写 OpenSubtitles API key 或 ASSRT token'
})

async function doSearch() {
  const provider = activeProvider.value
  if (!provider || !keyword.value.trim()) return
  loading.value = true
  error.value = ''
  items.value = []
  try {
    items.value = await provider.search({
      title: keyword.value.trim(),
      episode: props.episodeNumber > 0 ? props.episodeNumber : undefined,
      languages: [],
    })
    if (items.value.length === 0) error.value = '该源没有搜索到字幕'
  } catch (e: any) {
    error.value = e?.message || '搜索失败'
  } finally {
    loading.value = false
  }
}

async function download(item: SubtitleItem) {
  const provider = activeProvider.value
  if (!provider) return
  downloadingId.value = `${item.remoteId}`
  try {
    const files: SubtitleFile[] = await provider.download(item)
    emit('load', files)
  } catch (e: any) {
    error.value = e?.message || '下载失败'
  } finally {
    downloadingId.value = null
  }
}
</script>

<template>
  <n-modal
    :show="true"
    preset="card"
    title="在线搜索字幕"
    style="width: 560px"
    @close="emit('close')"
    @mask-click="emit('close')"
  >
    <div class="search-bar">
      <n-input v-model:value="keyword" placeholder="片名关键词" @keydown.enter="doSearch" />
      <n-select
        v-if="providerOptions.length"
        v-model:value="providerId"
        :options="providerOptions"
        style="width: 180px"
      />
      <n-button type="primary" :loading="loading" :disabled="!activeProvider" @click="doSearch">
        搜索
      </n-button>
    </div>

    <n-spin :show="loading">
      <n-empty v-if="!loading && providers.length === 0" description="没有可用在线源：请在 设置 → 播放 中填写 API key 或 token" />
      <n-empty v-else-if="!loading && items.length === 0 && !error" description="输入关键词后搜索" />
      <div v-if="error" class="error-line">{{ error }}</div>

      <div v-for="item in items" :key="`${item.remoteId}`" class="result-row">
        <div class="result-meta">
          <div class="result-name" :title="item.name">
            {{ item.name }}
          </div>
          <div class="result-sub">
            {{ item.language || '未知语言' }}<template v-if="item.downloads !== undefined"> · 下载 {{ item.downloads }}</template>
          </div>
        </div>
        <n-button
          size="small"
          :loading="downloadingId === item.remoteId"
          @click="download(item)"
        >
          下载
        </n-button>
      </div>
    </n-spin>
  </n-modal>
</template>

<style scoped>
.search-bar {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}
.error-line {
  color: #e88080;
  font-size: 12.5px;
  padding: 6px 0;
}
.result-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 4px;
  border-bottom: 1px solid var(--border);
}
.result-row:last-child { border-bottom: none; }
.result-meta { min-width: 0; }
.result-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.result-sub { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
</style>
