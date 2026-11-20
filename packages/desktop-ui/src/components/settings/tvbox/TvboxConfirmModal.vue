<script setup lang="ts">
// 删除订阅 / 清理导入源确认弹窗（OD tvbox-import.html .modal）：
// 展示目标订阅 + 真实待处理源数（countSubscriptionSources 按命名空间库存计数）。
// 删除隐含清源，避免孤儿源；清理保留订阅本身。
import { computed, ref } from 'vue'
import { NModal } from 'naive-ui'
import type { TvboxConfirmState } from '@/composables/useTvboxImport'

defineOptions({ name: 'TvboxConfirmModal' })

const props = defineProps<{
  confirm: TvboxConfirmState | null
  counts: { sites: number, lives: number }
}>()

const emit = defineEmits<{
  cancel: []
  confirm: []
}>()

const cancelBtn = ref<HTMLButtonElement | null>(null)

const show = computed({
  get: () => !!props.confirm,
  set: (v: boolean) => { if (!v) emit('cancel') },
})

const isRemove = computed(() => props.confirm?.mode === 'remove')
const title = computed(() => isRemove.value ? '删除订阅？' : '清理导入源？')
const desc = computed(() => isRemove.value
  ? '删除订阅时会同时清理它导入的源，避免留下无法归因的孤儿源。此操作不可撤销。'
  : '将清空该订阅已导入的点播与直播源，订阅本身保留，下次同步可重新拉取。')
const confirmText = computed(() => isRemove.value ? '删除并清理' : '确认清理')
const hasSources = computed(() => props.counts.sites + props.counts.lives > 0)
</script>

<template>
  <n-modal
    v-model:show="show"
    :style="{ width: '430px', maxWidth: 'calc(100vw - 48px)' }"
    transform-origin="center"
    @after-enter="cancelBtn?.focus()"
  >
    <div class="tvbox-confirm" role="dialog" aria-modal="true" aria-labelledby="tvbox-confirm-title">
      <template v-if="confirm">
        <h3 id="tvbox-confirm-title">{{ title }}</h3>
        <p class="modal-desc">{{ desc }}</p>
        <div class="modal-target">
          <span class="modal-name">{{ confirm.sub.name }}</span>
          <span class="modal-url">{{ confirm.sub.url }}</span>
        </div>
        <p class="modal-counts">
          <template v-if="hasSources">将处理 <b>{{ counts.sites }}</b> 个点播源、<b>{{ counts.lives }}</b> 个直播源。</template>
          <template v-else>该订阅尚未完成同步，当前没有可清理的源。</template>
        </p>
        <div class="modal-actions">
          <button ref="cancelBtn" class="rz-ghost" type="button" @click="emit('cancel')">取消</button>
          <button class="btn-danger" type="button" @click="emit('confirm')">{{ confirmText }}</button>
        </div>
      </template>
    </div>
  </n-modal>
</template>

<style scoped>
.tvbox-confirm {
  padding: 20px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-hover);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
}
.tvbox-confirm h3 { margin: 0 0 8px; font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }
.modal-desc { margin: 0; font-size: 12px; line-height: 1.7; color: var(--text-secondary); }
.modal-target {
  margin-top: 12px;
  padding: 10px 12px;
  background: var(--bg-base);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  min-width: 0;
}
.modal-name {
  display: block;
  font-size: 11.5px;
  font-weight: 550;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.modal-url {
  display: block;
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  color: var(--text-muted);
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.modal-counts { margin: 12px 0 0; font-size: 11.5px; line-height: 1.7; color: var(--text-muted); }
.modal-counts b { color: var(--text-secondary); font-weight: 550; }
.modal-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 20px; }

/* 实心危险按钮：danger 压深保白字对比度（WCAG AA），token 派生不引板外色 */
.btn-danger {
  height: 36px;
  padding: 0 16px;
  border: 0;
  background: color-mix(in oklab, var(--danger) 80%, black);
  color: #fff;
  font-size: 12px;
  font-weight: 550;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out);
}
.btn-danger:hover { background: color-mix(in oklab, var(--danger) 90%, black); }
</style>