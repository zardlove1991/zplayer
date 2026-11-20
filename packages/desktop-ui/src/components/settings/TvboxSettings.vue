<!-- TVBox 导入 section（OD tvbox-import.html 设计稿还原，2026-11）：
     组合面——页头 + 双栏网格（添加卡/订阅列表 + 右侧说明）+ 确认弹窗。
     状态与编排在 composables/useTvboxImport.ts，展示件在 settings/tvbox/*。
     业务逻辑承接旧实现：订阅 store + 同步编排 + drpy 网关 + 删除隐含清源。 -->
<script setup lang="ts">
import { ref } from 'vue'
import { NIcon } from 'naive-ui'
import { LinkOutline, RefreshOutline } from '@vicons/ionicons5'
import { useTvboxImport } from '@/composables/useTvboxImport'
import TvboxImportForm from './tvbox/TvboxImportForm.vue'
import TvboxSubscriptionCard from './tvbox/TvboxSubscriptionCard.vue'
import TvboxImportAside from './tvbox/TvboxImportAside.vue'
import TvboxConfirmModal from './tvbox/TvboxConfirmModal.vue'

defineOptions({ name: 'TvboxSettings' })

const {
  tvboxStore,
  form,
  adding,
  error,
  multiEntries,
  syncingIds,
  canSyncAll,
  confirm,
  confirmCounts,
  submit,
  addMulti,
  cancelMulti,
  runSync,
  syncAll,
  requestRemove,
  requestCleanup,
  cancelConfirm,
  confirmAction,
  updateSub,
  copyUrl,
} = useTvboxImport()

const formRef = ref<InstanceType<typeof TvboxImportForm> | null>(null)
</script>

<template>
  <div class="tvbox-page">
    <header class="tvbox-header">
      <p class="eyebrow"><span>设置</span><i>/</i><span class="current">视频</span></p>
      <h1>TVBox 导入</h1>
      <p class="lede">把公开的 TVBox、LunaTV 与多仓配置接入播放库，自动解析点播与直播源。</p>
    </header>

    <div class="page-grid">
      <div class="main-col">
        <TvboxImportForm
          ref="formRef"
          v-model:url="form.url"
          v-model:name="form.name"
          :busy="adding"
          :error="error"
          :multi-entries="multiEntries"
          @submit="submit"
          @multi-add="addMulti"
          @multi-cancel="cancelMulti"
          @clear-error="error = ''"
        />

        <section class="list-section">
          <div class="section-head">
            <div class="section-title">
              <h2>订阅列表</h2>
              <span class="count-pill">{{ tvboxStore.subscriptions.length }}</span>
            </div>
            <button
              v-if="tvboxStore.subscriptions.length"
              class="rz-ghost sync-all"
              type="button"
              :disabled="!canSyncAll"
              @click="syncAll"
            >
              <n-icon :size="12"><RefreshOutline /></n-icon><span>同步全部</span>
            </button>
          </div>

          <div v-if="!tvboxStore.subscriptions.length" class="empty panel">
            <div class="empty-orbit" aria-hidden="true">
              <div class="orbit-ring"></div>
              <div class="orbit-core"><n-icon :size="22"><LinkOutline /></n-icon></div>
              <span class="orbit-dot a"></span><span class="orbit-dot b"></span>
            </div>
            <h3>还没有配置订阅</h3>
            <p>粘贴配置地址后，这里会显示同步状态、导入范围与最近结果。</p>
            <div class="empty-actions">
              <button class="rz-ghost" type="button" @click="formRef?.focusUrl()">添加第一个订阅</button>
            </div>
          </div>

          <div v-else class="sub-cards">
            <TvboxSubscriptionCard
              v-for="sub in tvboxStore.subscriptions"
              :key="sub.id"
              :sub="sub"
              :syncing="syncingIds.includes(sub.id)"
              @sync="runSync(sub)"
              @toggle-enabled="updateSub(sub.id, { enabled: !sub.enabled })"
              @toggle-sites="updateSub(sub.id, { importSites: !sub.importSites })"
              @toggle-lives="updateSub(sub.id, { importLives: !sub.importLives })"
              @toggle-auto="updateSub(sub.id, { autoSync: !sub.autoSync })"
              @set-interval="v => updateSub(sub.id, { autoSyncIntervalMinutes: v })"
              @copy="copyUrl(sub.url)"
              @cleanup="requestCleanup(sub)"
              @remove="requestRemove(sub)"
            />
          </div>
        </section>
      </div>

      <aside class="side-col">
        <TvboxImportAside />
      </aside>
    </div>

    <TvboxConfirmModal
      :confirm="confirm"
      :counts="confirmCounts"
      @cancel="cancelConfirm"
      @confirm="confirmAction"
    />
  </div>
</template>

<style scoped>
.tvbox-page { padding: 4px 8px; max-width: 1020px; }

/* === 页头 === */
.eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}
.eyebrow i { font-style: normal; color: var(--text-disabled); }
.eyebrow .current { color: var(--text-secondary); }
.tvbox-header h1 {
  margin: 8px 0;
  font-family: var(--font-display);
  font-size: var(--text-h1, 32px);
  font-weight: 600;
  letter-spacing: var(--tracking-tighter, -0.02em);
  line-height: 1.16;
  color: var(--text-primary);
}
.lede { margin: 0; max-width: 570px; font-size: 13px; line-height: 1.7; color: var(--text-secondary); }

/* === 双栏网格 === */
.page-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 286px;
  gap: 26px;
  align-items: start;
  margin-top: 28px;
}
.main-col { min-width: 0; }
.side-col { min-width: 0; position: sticky; top: 0; }

/* 面板骨架：1px border + surface 分层，普通卡片不加阴影（DESIGN.md §6） */
.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}

/* === 订阅列表 === */
.list-section { margin-top: 28px; }
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.section-title { display: flex; align-items: center; gap: 8px; }
.section-title h2 { margin: 0; font-size: 15px; font-weight: 600; letter-spacing: -0.005em; }
.count-pill {
  min-width: 22px;
  height: 21px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: color-mix(in oklab, var(--text-primary) 2.5%, transparent);
  color: var(--text-secondary);
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
}
.sync-all { height: 30px; padding: 0 10px; font-size: 11.5px; }
.sub-cards { display: flex; flex-direction: column; gap: 12px; }

/* === 空态（轨道插画，主题色 tint） === */
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 32px 24px 28px;
}
.empty-orbit { position: relative; width: 100px; height: 84px; margin-bottom: 12px; }
.empty-orbit::before {
  content: "";
  position: absolute;
  inset: 0;
  background: radial-gradient(50% 50% at 50% 48%, color-mix(in oklab, var(--accent) 18%, transparent), transparent 72%);
}
.orbit-ring {
  position: absolute;
  left: 9px;
  right: 9px;
  top: 8px;
  bottom: 8px;
  border: 1px dashed var(--border-hover);
  border-radius: 50%;
  transform: rotate(-9deg);
}
.orbit-core {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 50px;
  height: 50px;
  border-radius: var(--radius-lg);
  display: grid;
  place-items: center;
  background: linear-gradient(180deg, color-mix(in oklab, var(--accent) 20%, transparent), color-mix(in oklab, var(--accent) 8%, transparent));
  border: 1px solid color-mix(in oklab, var(--accent) 36%, transparent);
  color: var(--accent-text);
}
.orbit-dot {
  position: absolute;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent-text);
  opacity: 0.65;
}
.orbit-dot.a { left: 12px; top: 30px; }
.orbit-dot.b { right: 15px; top: 48px; width: 4px; height: 4px; opacity: 0.4; }
.empty h3 { margin: 0 0 6px; font-size: 15px; font-weight: 600; }
.empty p { margin: 0; max-width: 400px; font-size: 12.5px; line-height: 1.7; color: var(--text-muted); }
.empty-actions { display: flex; align-items: center; gap: 12px; margin-top: 20px; flex-wrap: wrap; justify-content: center; }

/* === 组件级窄窗断点（DESIGN.md §5.1：每级收缩显式声明） === */
@media (max-width: 1240px) {
  .page-grid { grid-template-columns: minmax(0, 1fr) 260px; gap: 20px; }
}
@media (max-width: 1024px) {
  .page-grid { grid-template-columns: 1fr; gap: 24px; }
  .side-col { position: static; }
}
@media (max-width: 720px) {
  .tvbox-header h1 { font-size: 26px; }
  .empty { padding: 28px 16px 24px; }
}
</style>