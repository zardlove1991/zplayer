<!-- 小说阅读设置 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { NButton, NSwitch } from 'naive-ui'
import { useNovelSettingStore, READER_THEMES, FONT_SIZE_OPTIONS, LINE_HEIGHT_OPTIONS } from '@zplayer/shared/novel'

defineOptions({ name: 'NovelSettings' })

const novelSetting = useNovelSettingStore()
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">阅读设置</h2>

    <section class="setting-section">
      <h3 class="section-title">字号</h3>
      <div class="rate-row">
        <n-button
          v-for="size in FONT_SIZE_OPTIONS"
          :key="size"
          size="small"
          :type="novelSetting.fontSize === size ? 'primary' : 'default'"
          @click="novelSetting.fontSize = size"
        >
          {{ size }}
        </n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">行距</h3>
      <div class="rate-row">
        <n-button
          v-for="lh in LINE_HEIGHT_OPTIONS"
          :key="lh"
          size="small"
          :type="novelSetting.lineHeight === lh ? 'primary' : 'default'"
          @click="novelSetting.lineHeight = lh"
        >
          {{ lh.toFixed(1) }}
        </n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">阅读主题</h3>
      <div class="rate-row">
        <n-button
          v-for="t in READER_THEMES"
          :key="t.value"
          size="small"
          :type="novelSetting.readerTheme === t.value ? 'primary' : 'default'"
          @click="novelSetting.readerTheme = t.value"
        >
          {{ t.label }}
        </n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">翻页方式</h3>
      <div class="rate-row">
        <n-button size="small" :type="novelSetting.turnPageType === 'cover' ? 'primary' : 'default'" @click="novelSetting.turnPageType = 'cover'">覆盖</n-button>
        <n-button size="small" :type="novelSetting.turnPageType === 'transition' ? 'primary' : 'default'" @click="novelSetting.turnPageType = 'transition'">滑动</n-button>
        <n-button size="small" :type="novelSetting.turnPageType === 'none' ? 'primary' : 'default'" @click="novelSetting.turnPageType = 'none'">无动画</n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">行为</h3>
      <div class="set-row">
        <span class="set-text">自动加载下一章</span>
        <n-switch v-model:value="novelSetting.autoLoadNext" />
      </div>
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

.rate-row { display: flex; gap: 8px; flex-wrap: wrap; }
</style>
