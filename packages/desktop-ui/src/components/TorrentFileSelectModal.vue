<script setup lang="ts">
// 磁力任务文件勾选弹窗：添加/续传完成后选择要下载的文件——确认前不下载任何内容。
// 管理模式（任务行「文件」按钮）initialSelected 带当前勾选；初始添加模式为空数组，严格等用户勾选。
import { computed, ref, watch } from 'vue'
import { NButton, NCheckbox, NModal } from 'naive-ui'

interface TorrentFileItem {
  path: string
  name: string
  length: number
  isSelected?: boolean
  progress?: number
}

const props = defineProps<{
  show: boolean
  name: string
  files: TorrentFileItem[]
  initialSelected?: string[]
}>()
const emit = defineEmits<{
  (e: 'confirm', wantedPaths: string[]): void
  (e: 'close'): void
}>()

const checked = ref<Set<string>>(new Set())
// 每次打开按 initialSelected 重置（管理模式=当前勾选，初始模式=全不选）
watch(() => props.show, (v) => {
  if (v) checked.value = new Set(props.initialSelected ?? [])
})

function toggle(path: string, val: boolean) {
  const next = new Set(checked.value)
  if (val) next.add(path)
  else next.delete(path)
  checked.value = next
}

const canConfirm = computed(() => checked.value.size > 0)

function confirm() {
  if (!canConfirm.value) return
  emit('confirm', [...checked.value])
}

function fmtBytes(n?: number): string {
  if (!n) return '0 B'
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024).toFixed(0)} KB`
}
</script>

<template>
  <n-modal
    :show="props.show"
    preset="card"
    title="选择要下载的文件"
    style="width: 560px"
    @mask-click="emit('close')"
    @close="emit('close')"
  >
    <div class="head-hint">{{ props.name }} · 共 {{ props.files.length }} 个文件，确认前不会下载任何内容</div>
    <div class="file-list">
      <div v-for="file in props.files" :key="file.path" class="file-row">
        <n-checkbox
          :checked="checked.has(file.path)"
          @update:checked="(v: boolean) => toggle(file.path, v)"
        />
        <span class="file-name" :title="file.path">{{ file.name }}</span>
        <span class="file-meta">
          {{ fmtBytes(file.length) }}{{ (file.progress ?? 0) > 0 && (file.progress ?? 0) < 1 ? ` · 已下 ${Math.round((file.progress ?? 0) * 100)}%` : '' }}
        </span>
      </div>
    </div>
    <div class="actions">
      <n-button quaternary @click="emit('close')">取消（暂不下载）</n-button>
      <n-button type="primary" :disabled="!canConfirm" @click="confirm">
        开始下载（已选 {{ checked.size }} 个）
      </n-button>
    </div>
    <div class="foot-hint">取消后任务保持等待；之后可随时点任务行的「文件」重新勾选。正在播放的文件请先停止播放再取消勾选。</div>
  </n-modal>
</template>

<style scoped>
.head-hint { font-size: 12.5px; color: var(--text-secondary); margin-bottom: 10px; }
.file-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 320px;
  overflow-y: auto;
}
.file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 4px 2px;
}
.file-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--text-primary);
}
.file-meta { flex-shrink: 0; font-size: 11.5px; color: var(--text-muted); }
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 12px;
}
.foot-hint { margin-top: 8px; font-size: 11px; color: var(--text-muted); }
</style>
