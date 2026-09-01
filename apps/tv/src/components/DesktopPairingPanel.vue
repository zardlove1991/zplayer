<script setup lang="ts">
import { computed } from 'vue'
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
</script>

<template>
  <section class="setting-section">
    <div class="pairing-header">
      <div>
        <h3 class="section-title">桌面端一键配对</h3>
        <p class="section-description">先在 desktop「设置 → 数据同步」开启 TV 配对。</p>
      </div>
      <NTag :type="statusType">{{ pairing.statusText.value }}</NTag>
    </div>

    <div class="scan-actions">
      <NButton
        size="small"
        v-tv-focus
        :disabled="busy"
        :loading="pairing.phase.value === 'discovering'"
        @click="pairing.discover()"
      >
        重新扫描
      </NButton>
    </div>

    <div v-if="pairing.endpoints.value.length" class="endpoint-list">
      <button
        v-for="endpoint in pairing.endpoints.value"
        :key="endpoint.instanceId"
        type="button"
        class="endpoint"
        v-tv-focus
        :class="{ active: pairing.selectedEndpoint.value?.instanceId === endpoint.instanceId }"
        @click="pairing.selectEndpoint(endpoint)"
      >
        {{ endpointLabel(endpoint.host, endpoint.port) }}
      </button>
    </div>
    <div v-else class="set-hint">未自动发现桌面端。浏览器调试没有 UDP 能力，可填 desktop 显示的地址。</div>
    <div v-if="pairing.phase.value === 'discovering'" class="set-hint">扫描期间请保持电视屏幕常亮，避免 WiFi 休眠丢包。</div>

    <div v-if="pairing.phase.value !== 'done'" class="manual-form">
      <label class="manual-field">
        <span>桌面端 IP</span>
        <input v-model="pairing.manualHost.value" v-tv-focus type="text" placeholder="192.168.1.10">
      </label>
      <label class="manual-field manual-port">
        <span>端口</span>
        <input v-model="pairing.manualPort.value" v-tv-focus type="number" inputmode="numeric" placeholder="52123">
      </label>
      <NButton
        size="small"
        v-tv-focus
        :disabled="!pairing.manualValid.value"
        @click="pairing.useManualEndpoint()"
      >
        使用
      </NButton>
    </div>

    <div v-if="pairing.phase.value === 'pin' || pairing.phase.value === 'pairing'" class="pin-panel">
      <div class="pin-cells">
        <span
          v-for="index in 6"
          :key="index"
          :class="{ filled: pairing.pin.value.length >= index }"
        >
          {{ pairing.pin.value[index - 1] || '' }}
        </span>
      </div>
      <div class="keypad">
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

    <div v-else-if="pairing.phase.value === 'importing'" class="set-hint">
      配对成功，正在校验并导入配置...
    </div>
    <div v-else-if="pairing.phase.value === 'loading-plugin'" class="set-hint">
      配置导入成功，正在从 WebDAV 拉取聚合插件...
    </div>
    <div v-else-if="pairing.phase.value === 'done'" class="pairing-result">
      <div class="result-title">配对完成</div>
      <div v-if="pairing.pluginMessage.value" class="set-hint">{{ pairing.pluginMessage.value }}</div>
      <div v-if="pairing.pluginWarning.value" class="warning">{{ pairing.pluginWarning.value }}</div>
      <NButton
        size="small"
        v-tv-focus
        :disabled="pairing.phase.value === 'loading-plugin'"
        @click="pairing.retryPlugin()"
      >
        重新拉取插件
      </NButton>
    </div>

    <div v-if="pairing.errorMessage.value" class="warning">{{ pairing.errorMessage.value }}</div>
    <div class="set-hint">配对只导入 WebDAV 和聚合插件配置；TV 启动或回到前台时会自动刷新插件。</div>
  </section>
</template>

<style scoped>
.pairing-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}
.section-description {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
}
.scan-actions {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 10px;
}
.endpoint-list,
.keypad {
  display: grid;
  gap: 8px;
}
.endpoint-list {
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  margin-bottom: 12px;
}
.endpoint,
.keypad button {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.endpoint {
  height: 38px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.endpoint.active {
  border-color: var(--accent);
  color: var(--accent);
}
.endpoint:hover,
.endpoint.tv-focused,
.keypad button:hover,
.keypad button.tv-focused {
  background: var(--bg-hover);
  border-color: var(--border-hover);
}
.manual-form {
  display: grid;
  grid-template-columns: minmax(160px, 1fr) 100px auto;
  gap: 8px;
  align-items: end;
  margin-bottom: 14px;
}
.manual-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  color: var(--text-secondary);
  font-size: 12px;
}
.manual-field input {
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}
.manual-port input {
  text-align: center;
}
.pin-panel {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elevated);
}
.pin-cells {
  display: flex;
  gap: 8px;
}
.pin-cells span {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 52px;
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text-primary);
  font-size: 24px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.pin-cells span.filled {
  border-color: var(--accent);
}
.keypad {
  grid-template-columns: repeat(3, 84px);
}
.keypad button {
  height: 44px;
  font-size: 16px;
}
.pairing-result {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}
.result-title {
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 700;
}
.warning {
  margin-top: 10px;
  color: #f59e0b;
  font-size: 12px;
  line-height: 1.6;
}
@media (max-width: 640px) {
  .manual-form {
    grid-template-columns: 1fr 96px;
  }
  .manual-form > :last-child {
    grid-column: 1 / -1;
  }
}
</style>
