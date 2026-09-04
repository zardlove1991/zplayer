<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { NButton, NTag } from 'naive-ui'
import { useDesktopPairing } from '../composables/useDesktopPairing'

const pairing = useDesktopPairing()

const statusType = computed(() => {
  if (pairing.phase.value === 'done') return 'success'
  if (pairing.phase.value === 'idle') return 'default'
  return 'info'
})

const busy = computed(() => ['discovering', 'pairing', 'importing', 'loading-plugin'].includes(pairing.phase.value))
const keypadNumbers = ['1', '2', '3', '4', '5', '6', '7', '8', '9']

function endpointLabel(host: string, port: number) {
  return `${host}:${port}`
}

// 设置页数据链路卡片「配对已失效 → 重新配对」会滚动到这里并触发一次重扫
function onRescanEvent() {
  if (!busy.value) void pairing.discover()
}
onMounted(() => window.addEventListener('zplayer-tv:rescan', onRescanEvent))
onUnmounted(() => window.removeEventListener('zplayer-tv:rescan', onRescanEvent))

// === 步骤条：发现桌面端 → 输入 PIN → 完成 ===
const STEPS = ['发现桌面端', '输入 PIN', '完成导入']
const stepIndex = computed(() => {
  const phase = pairing.phase.value
  if (phase === 'pin' || phase === 'pairing') return 1
  if (phase === 'importing' || phase === 'loading-plugin' || phase === 'done') return 2
  return 0
})
</script>

<template>
  <section class="setting-section pairing-panel">
    <!-- 头部：图标 + 标题 + 状态/重扫 -->
    <header class="pp-head">
      <div class="pp-head-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="2" y="3" width="20" height="14" rx="2" />
          <path d="M8 21h8M12 17v4" />
        </svg>
      </div>
      <div class="pp-head-copy">
        <h3 class="pp-title">桌面端一键配对</h3>
        <p class="pp-sub">与桌面端连同一局域网即可自动发现；先在 desktop「设置 → 数据同步」开启 TV 配对</p>
      </div>
      <div class="pp-head-actions">
        <NButton
          size="small"
          v-tv-focus
          :disabled="busy"
          :loading="pairing.phase.value === 'discovering'"
          @click="pairing.discover()"
        >
          重新扫描
        </NButton>
        <NTag :type="statusType" round>{{ pairing.statusText.value }}</NTag>
      </div>
    </header>

    <!-- 步骤条 -->
    <ol class="pp-steps">
      <li
        v-for="(label, index) in STEPS"
        :key="label"
        class="pp-step"
        :class="{ 'is-active': stepIndex === index, 'is-done': stepIndex > index }"
      >
        <span class="pp-step-dot">{{ stepIndex > index ? '✓' : index + 1 }}</span>
        <span class="pp-step-label">{{ label }}</span>
        <span v-if="index < STEPS.length - 1" class="pp-step-line" aria-hidden="true"></span>
      </li>
    </ol>

    <!-- 第 1 步：设备发现 + 手动连接 -->
    <template v-if="stepIndex === 0">
      <div v-if="pairing.endpoints.value.length" class="pp-devices">
        <button
          v-for="endpoint in pairing.endpoints.value"
          :key="endpoint.instanceId"
          type="button"
          class="pp-device"
          v-tv-focus
          :class="{ 'is-active': pairing.selectedEndpoint.value?.instanceId === endpoint.instanceId }"
          @click="pairing.selectEndpoint(endpoint)"
        >
          <svg class="pp-device-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="4" y="2" width="16" height="20" rx="2" />
            <path d="M9 22h6" />
          </svg>
          <span class="pp-device-addr">{{ endpointLabel(endpoint.host, endpoint.port) }}</span>
          <span class="pp-device-hint">{{ pairing.selectedEndpoint.value?.instanceId === endpoint.instanceId ? '已选择' : '点击选择' }}</span>
        </button>
      </div>
      <div v-else class="pp-empty">
        <p class="pp-empty-title">未自动发现桌面端</p>
        <p class="pp-empty-desc">浏览器调试没有 UDP 能力；真机扫不到时，多为路由器开了 AP 隔离，用下方手动连接</p>
      </div>

      <div class="pp-manual">
        <span class="pp-manual-label">找不到设备？手动输入地址</span>
        <div class="pp-manual-form">
          <input v-model="pairing.manualHost.value" v-tv-focus type="text" placeholder="桌面端 IP，如 192.168.1.10">
          <input v-model="pairing.manualPort.value" v-tv-focus type="number" inputmode="numeric" placeholder="端口" class="pp-input-port">
          <NButton
            size="small"
            v-tv-focus
            :disabled="!pairing.manualValid.value"
            @click="pairing.useManualEndpoint()"
          >
            连接
          </NButton>
        </div>
      </div>
      <div v-if="pairing.phase.value === 'discovering'" class="set-hint">扫描期间请保持电视屏幕常亮，避免 WiFi 休眠丢包。</div>
    </template>

    <!-- 第 2 步：PIN 键盘 -->
    <div v-if="pairing.phase.value === 'pin' || pairing.phase.value === 'pairing'" class="pp-pin">
      <p class="pp-pin-title">输入桌面端显示的 6 位 PIN</p>
      <div class="pp-pin-cells">
        <span
          v-for="index in 6"
          :key="index"
          :class="{ filled: pairing.pin.value.length >= index }"
        >
          {{ pairing.pin.value[index - 1] || '' }}
        </span>
      </div>
      <div class="pp-keypad">
        <button
          v-for="number in keypadNumbers"
          :key="number"
          type="button"
          v-tv-focus
          @click="pairing.inputDigit(number)"
        >
          {{ number }}
        </button>
        <button type="button" v-tv-focus @click="pairing.clearPin()">重输</button>
        <button type="button" v-tv-focus @click="pairing.inputDigit('0')">0</button>
        <button type="button" v-tv-focus @click="pairing.backspacePin()">删除</button>
      </div>
      <NButton
        type="primary"
        size="small"
        v-tv-focus
        :disabled="busy"
        :loading="pairing.phase.value === 'pairing'"
        @click="pairing.pair()"
      >
        确认配对
      </NButton>
    </div>

    <div v-else-if="pairing.phase.value === 'importing'" class="pp-note">
      配对成功，正在校验并导入配置...
    </div>
    <div v-else-if="pairing.phase.value === 'loading-plugin'" class="pp-note">
      配置导入成功，正在从 WebDAV 拉取聚合插件...
    </div>

    <!-- 第 3 步：完成 -->
    <div v-if="pairing.phase.value === 'done'" class="pp-done">
      <span class="pp-done-icon" aria-hidden="true">✓</span>
      <div class="pp-done-copy">
        <p class="pp-done-title">配对完成</p>
        <div v-if="pairing.pluginMessage.value" class="pp-done-desc">{{ pairing.pluginMessage.value }}</div>
        <div v-if="pairing.pluginWarning.value" class="pp-done-warn">{{ pairing.pluginWarning.value }}</div>
      </div>
      <NButton
        size="small"
        v-tv-focus
        @click="pairing.retryPlugin()"
      >
        重新拉取插件
      </NButton>
    </div>

    <div v-if="pairing.errorMessage.value" class="warning">{{ pairing.errorMessage.value }}</div>
    <p class="pp-foot">配对只导入 WebDAV 和聚合插件配置；TV 启动或回到前台时会自动刷新插件。</p>
  </section>
</template>

<style scoped>
.pairing-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* === 头部 === */
.pp-head {
  display: flex;
  align-items: center;
  gap: 14px;
}
.pp-head-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-md);
  background: var(--accent-bg);
  color: var(--accent);
  flex-shrink: 0;
}
.pp-head-icon svg { width: 24px; height: 24px; }
.pp-head-copy {
  flex: 1;
  min-width: 0;
}
.pp-title {
  margin: 0 0 3px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}
.pp-sub {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}
.pp-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

/* === 步骤条 === */
.pp-steps {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  padding: 12px 14px;
  list-style: none;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
}
.pp-step {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.pp-step-dot {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 1px solid var(--border-hover);
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
  transition: all 0.2s;
}
.pp-step-label {
  font-size: 12.5px;
  color: var(--text-muted);
  white-space: nowrap;
}
.pp-step-line {
  width: 28px;
  height: 1px;
  background: var(--border);
  margin: 0 4px;
}
.pp-step.is-active .pp-step-dot {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
}
.pp-step.is-active .pp-step-label {
  color: var(--text-primary);
  font-weight: 600;
}
.pp-step.is-done .pp-step-dot {
  border-color: var(--accent);
  background: var(--accent-bg);
  color: var(--accent);
}
.pp-step.is-done .pp-step-label { color: var(--text-secondary); }

/* === 设备列表 === */
.pp-devices {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}
.pp-device {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, transform 0.22s cubic-bezier(0.2, 0.8, 0.3, 1.15);
}
.pp-device:hover,
.pp-device.tv-focused { border-color: var(--border-hover); background: var(--bg-hover); }
.pp-device.tv-focused { transform: translateX(3px); }
.pp-device.is-active {
  border-color: var(--accent);
  background: var(--accent-bg);
}
.pp-device-icon {
  width: 20px;
  height: 20px;
  color: var(--text-secondary);
  flex-shrink: 0;
}
.pp-device.is-active .pp-device-icon { color: var(--accent); }
.pp-device-addr {
  flex: 1;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.pp-device-hint { font-size: 11.5px; color: var(--text-muted); flex-shrink: 0; }
.pp-device.is-active .pp-device-hint { color: var(--accent); }

/* === 发现为空 === */
.pp-empty {
  padding: 14px 16px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  text-align: center;
}
.pp-empty-title {
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}
.pp-empty-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.6;
}

/* === 手动连接 === */
.pp-manual {
  padding-top: 2px;
}
.pp-manual-label {
  display: block;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--text-muted);
}
.pp-manual-form {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) 110px auto;
  gap: 8px;
  align-items: center;
}
.pp-manual-form input {
  height: 40px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  transition: border-color 0.15s;
}
.pp-manual-form input:focus {
  outline: none;
  border-color: var(--accent);
}
.pp-input-port { text-align: center; }

/* === PIN 键盘 === */
.pp-pin {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 20px 16px 18px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
}
.pp-pin-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}
.pp-pin-cells {
  display: flex;
  gap: 10px;
}
.pp-pin-cells span {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 56px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-card, transparent);
  color: var(--text-primary);
  font-size: 26px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.pp-pin-cells span.filled {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
}
.pp-keypad {
  display: grid;
  grid-template-columns: repeat(3, 92px);
  gap: 10px;
}
.pp-keypad button {
  height: 46px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-card, transparent);
  color: var(--text-primary);
  font: inherit;
  font-size: 17px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.pp-keypad button:hover,
.pp-keypad button.tv-focused {
  background: var(--bg-hover);
  border-color: var(--border-hover);
}

/* === 中间态 / 完成态 === */
.pp-note {
  padding: 12px 16px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  font-size: 13px;
  color: var(--text-secondary);
  text-align: center;
}
.pp-done {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid color-mix(in oklab, var(--accent) 45%, transparent);
  border-radius: var(--radius-sm);
  background: var(--accent-bg);
}
.pp-done-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  font-weight: 700;
  flex-shrink: 0;
}
.pp-done-copy { flex: 1; min-width: 0; }
.pp-done-title {
  margin: 0 0 2px;
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
}
.pp-done-desc { font-size: 12px; color: var(--text-secondary); line-height: 1.5; }
.pp-done-warn { font-size: 12px; color: #f59e0b; line-height: 1.5; }

.pp-foot {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.6;
}

@media (max-width: 640px) {
  .pp-manual-form {
    grid-template-columns: 1fr 96px;
  }
  .pp-manual-form > :last-child {
    grid-column: 1 / -1;
  }
}
</style>
