<script setup lang="ts">
import { computed } from 'vue'
import { NButton, NTag } from 'naive-ui'
import type { TvPairingStatus } from '../../../../apps/desktop/src/types/electron'

const props = defineProps<{
  status: TvPairingStatus | null
  starting: boolean
  remainingSeconds: number
  completedDevice: string
  errorMessage: string
  configured: boolean
}>()

const emit = defineEmits<{
  start: []
  stop: []
}>()

const addressText = computed(() => props.status?.addresses?.slice(0, 2).join(' / ') || '')

// 倒计时进度(0-100)。自己从 status.expiresAt + ttlMs 算,避免依赖父组件传的 prop
// (HMR 缓存或父组件忘传时,这里仍能正确渲染)
const progressPercent = computed(() => {
  const expiresAt = props.status?.expiresAt
  if (!expiresAt) return 0
  const totalMs = (props.status as { ttlMs?: number } | null)?.ttlMs ?? 300_000
  const remainingMs = Math.max(0, expiresAt - Date.now())
  return Math.min(100, Math.round((remainingMs / totalMs) * 100))
})

function copyPin() {
  const pin = props.status?.pin
  if (!pin) return
  void navigator.clipboard?.writeText?.(pin)
}
</script>

<template>
  <section class="setting-section pairing-panel">
    <div class="pairing-header">
      <h3 class="section-title">TV 一键配对</h3>
      <NTag v-if="status?.running" type="success" round>
        <span class="dot dot-pulse" />等待 TV 输入 PIN
      </NTag>
      <NTag v-else-if="completedDevice" type="success" round>
        <span class="dot dot-ok" />配对完成
      </NTag>
      <NTag v-else-if="errorMessage" type="error" round>
        <span class="dot dot-err" />配对失败
      </NTag>
      <NTag v-else round>
        <span class="dot dot-idle" />未开启
      </NTag>
    </div>

    <!-- 配对中：突出 PIN + 进度条 -->
    <div v-if="status?.running" class="pairing-card">
      <div class="pairing-pin-label">在 TV 端「设置 → 初始配对」输入此 PIN</div>
      <div class="pairing-pin" :title="'点击复制 PIN'" @click="copyPin">
        {{ status.pin }}
      </div>
      <div class="pairing-progress">
        <div class="pairing-progress-bar" :style="{ width: progressPercent + '%' }" />
      </div>
      <div class="pairing-meta">
        <div class="meta-row">
          <span class="meta-key">剩余时间</span>
          <span class="meta-val countdown-num">{{ remainingSeconds }} 秒</span>
        </div>
        <div class="meta-row" v-if="addressText">
          <span class="meta-key">本机地址</span>
          <span class="meta-val mono">{{ addressText }}:{{ status.port }}</span>
        </div>
        <div v-if="status.broadcastError" class="pairing-warn">
          自动发现不可用,请在 TV 端「初始配对」里选「手动连接」并填上述地址
        </div>
      </div>
    </div>

    <!-- 配对成功 -->
    <div v-else-if="completedDevice" class="pairing-banner pairing-banner-success">
      <span class="badge-icon">✓</span>
      <span>{{ completedDevice }} 已导入配置并拉取聚合插件</span>
    </div>

    <!-- 错误（未在配对中） -->
    <div v-else-if="errorMessage" class="pairing-banner pairing-banner-error">
      <span class="badge-icon">!</span>
      <span>{{ errorMessage }}</span>
    </div>

    <!-- 空闲态 -->
    <div v-else class="pairing-idle">
      <p v-if="!configured" class="pairing-idle-blocked">
        还不能发起配对：先在上方「数据同步」填写 WebDAV 账号并保存，配对要把这份配置交给 TV
      </p>
      <p v-else>桌面端启动后,TV 端打开「设置 → 初始配对」即可自动发现本机</p>
    </div>

    <div class="sync-actions">
      <NButton
        type="primary"
        size="medium"
        :loading="starting"
        :disabled="!configured || (!!status?.running)"
        @click="emit('start')"
      >
        {{ status?.running ? '配对中…' : '开始配对' }}
      </NButton>
      <NButton v-if="status?.running" size="medium" @click="emit('stop')">停止</NButton>
    </div>

    <div class="pairing-foot">仅传输 WebDAV 与聚合插件配置,不包含 AI、TMDB 和本地数据</div>
  </section>
</template>

<style scoped>
.pairing-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* === 顶部标题 + 状态标签 === */
.pairing-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

/* n-tag 把 children 渲染到 .n-tag__content 内,直接改它的对齐 + 间距 */
.pairing-header :deep(.n-tag__content) {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding-left: 0;
}

/* === 状态圆点 === */
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  display: inline-block;
  flex-shrink: 0;
  /* 拉近与文字的距离(抵消 n-tag 内容区左侧 padding + 字符间距) */
  margin-right: -1px;
}
.dot-pulse {
  background: var(--accent);
  animation: pairing-pulse 1.4s ease-in-out infinite;
}
.dot-ok { background: #67c23a; }
.dot-err { background: #f56c6c; }
.dot-idle { background: var(--text-muted); }

@keyframes pairing-pulse {
  0%, 100% { opacity: 1; transform: scale(1); box-shadow: 0 0 0 0 var(--accent); }
  50% { opacity: 0.6; transform: scale(1.25); box-shadow: 0 0 0 4px transparent; }
}

/* === 配对中卡片 === */
.pairing-card {
  background: linear-gradient(135deg, var(--bg-card) 0%, var(--bg-elevated) 100%);
  border: 1px solid var(--accent);
  border-radius: 12px;
  padding: 22px 24px 18px;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.08);
}

.pairing-pin-label {
  font-size: 11px;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.12em;
  font-weight: 600;
  margin-bottom: 6px;
  text-align: center;
}

.pairing-pin {
  font-size: 56px;
  font-weight: 800;
  font-family: 'SF Mono', 'Monaco', 'Cascadia Code', 'Consolas', 'Menlo', monospace;
  letter-spacing: 0.35em;
  text-align: center;
  color: var(--accent);
  text-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
  padding: 8px 0 14px;
  user-select: all;
  cursor: pointer;
  transition: transform 0.15s ease;
}
.pairing-pin:hover { transform: scale(1.02); }
.pairing-pin:active { transform: scale(0.98); }

/* 进度条 */
.pairing-progress {
  height: 4px;
  background: var(--border);
  border-radius: 2px;
  overflow: hidden;
  margin-bottom: 14px;
}

.pairing-progress-bar {
  height: 100%;
  background: linear-gradient(90deg, var(--accent), color-mix(in srgb, var(--accent) 70%, white 30%));
  border-radius: 2px;
  transition: width 1s linear;
}

.pairing-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}

.meta-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.meta-key {
  color: var(--text-secondary);
}

.meta-val {
  color: var(--text-primary);
  font-weight: 500;
}

.countdown-num {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--accent);
}

.mono {
  font-family: 'SF Mono', 'Monaco', 'Cascadia Code', 'Consolas', 'Menlo', monospace;
  font-size: 12.5px;
}

.pairing-warn {
  margin-top: 4px;
  padding: 8px 12px;
  background: rgba(245, 108, 108, 0.08);
  border-left: 3px solid #f56c6c;
  border-radius: 0 4px 4px 0;
  color: #f56c6c;
  font-size: 12px;
  line-height: 1.5;
}

/* === 成功 / 错误 横条 === */
.pairing-banner {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-radius: 6px;
  font-size: 13.5px;
  line-height: 1.5;
}

.pairing-banner-success {
  background: rgba(103, 194, 58, 0.08);
  border-left: 3px solid #67c23a;
  color: var(--text-primary);
}

.pairing-banner-error {
  background: rgba(245, 108, 108, 0.08);
  border-left: 3px solid #f56c6c;
  color: #f56c6c;
}

.badge-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  color: white;
  font-weight: 700;
  font-size: 13px;
  flex-shrink: 0;
}
.pairing-banner-success .badge-icon { background: #67c23a; }
.pairing-banner-error .badge-icon { background: #f56c6c; }

/* === 空闲态 === */
.pairing-idle {
  padding: 18px 16px;
  background: var(--bg-card);
  border: 1px dashed var(--border);
  border-radius: 8px;
  text-align: center;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.5;
}
.pairing-idle p { margin: 0; }
/* WebDAV 未配置时的引导：和禁用的「开始配对」按钮互相解释 */
.pairing-idle-blocked {
  color: #e6a23c;
}

/* === 操作按钮 === */
.sync-actions {
  display: flex;
  gap: 8px;
}

/* === 底部说明 === */
.pairing-foot {
  font-size: 12px;
  color: var(--text-muted);
  text-align: center;
  line-height: 1.5;
}
</style>
