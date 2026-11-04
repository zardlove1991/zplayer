<!-- 首页发现 section（批次 G）：推荐源选择 + 区块开关 + 缓存刷新。
     数据层在 @zplayer/shared/video/discover；本面板只写偏好（AGENTS：勿回填 Settings.vue）。 -->
<script setup lang="ts">
import { NRadioButton, NRadioGroup, NSwitch, useMessage } from 'naive-ui'
import {
  DISCOVER_SOURCE_NAMES,
  clearDiscoverCache,
  useDiscoverStore,
} from '@zplayer/shared/video'
import type { DiscoverSource } from '@zplayer/shared/video'

defineOptions({ name: 'DiscoverSettings' })

const message = useMessage()
const store = useDiscoverStore()

function onRefreshCache() {
  clearDiscoverCache()
  message.success('已清空发现层缓存，下次打开首页重新拉取')
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">首页发现</h2>

    <section class="setting-section">
      <h3 class="section-title">推荐内容源</h3>
      <div class="set-row">
        <span class="set-text">内容来源</span>
        <n-radio-group :value="store.source" size="small" @update:value="v => store.setSource(v as DiscoverSource)">
          <n-radio-button value="hotlist">{{ DISCOVER_SOURCE_NAMES.hotlist }}</n-radio-button>
          <n-radio-button value="douban">{{ DISCOVER_SOURCE_NAMES.douban }}</n-radio-button>
        </n-radio-group>
      </div>
      <div class="set-hint">
        热榜来自 60s 公共 API（豆瓣周榜 ×5 + 百度热播剧，主备实例自动回退，缓存 1 小时）；
        豆瓣分类走 movie.douban.com 非官方端点（有频控/改版风险，缓存 10 分钟，失败时首页区块静默隐藏）。
        选择立即生效，只影响本设备。
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">显示</h3>
      <div class="set-row">
        <span class="set-text">首页显示发现区块</span>
        <n-switch :value="store.enabled" @update:value="v => store.enabled = v" />
      </div>
      <div class="set-hint">
        发现区块默认收起（正文零占用），入口是首页右上角的「发现 ▾」小字按钮，
        点击铺开海报墙；收起后入口回到右上角。偏好会记住；
        关闭后首页只保留当前源分类；未配置源的空态页也会恢复纯引导按钮。
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">缓存</h3>
      <div class="set-row">
        <span class="set-text">清空发现层缓存</span>
        <button class="ghost-btn" @click="onRefreshCache">立即清空</button>
      </div>
      <div class="set-hint">想立刻看最新榜单可手动清空；正常情况下热榜 1 小时、豆瓣分类 10 分钟自动过期。</div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; line-height: 1.7; }

.ghost-btn {
  font-size: 12px;
  color: var(--text-secondary);
  background: none;
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 4px 14px;
  cursor: pointer;
  font-family: inherit;
  transition: all 0.15s;
}
.ghost-btn:hover { color: var(--accent); border-color: var(--accent); }
</style>
