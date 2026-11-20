<script setup lang="ts">
// 右侧说明面板（OD tvbox-import.html #import-reference）：解析范围 + 同步规则。
// 纯静态文案，与同步实现口径一致（useTvboxConfig / useTvboxAutoSync）。
import { NIcon } from 'naive-ui'
import {
  CheckmarkOutline,
  CloudOfflineOutline,
  CloudOutline,
  RefreshOutline,
  RemoveOutline,
} from '@vicons/ionicons5'

defineOptions({ name: 'TvboxImportAside' })
</script>

<template>
  <div class="panel aside-panel">
    <div class="aside-block">
      <p class="overline">解析范围</p>
      <h3 class="aside-title">配置会变成什么</h3>
      <div class="cap-row">
        <n-icon :size="14"><CheckmarkOutline /></n-icon>
        <div class="cap-text"><span class="cap-name">点播源</span><span class="cap-desc">JSON CMS / XML 采集</span></div>
      </div>
      <div class="cap-row">
        <n-icon :size="14"><CheckmarkOutline /></n-icon>
        <div class="cap-text"><span class="cap-name">直播源</span><span class="cap-desc">m3u / txt 清单</span></div>
      </div>
      <div class="cap-row">
        <n-icon :size="14"><CheckmarkOutline /></n-icon>
        <div class="cap-text"><span class="cap-name">脚本源</span><span class="cap-desc">type 3 drpy，经本地引擎翻译</span></div>
      </div>
      <div class="cap-row">
        <n-icon :size="14"><CheckmarkOutline /></n-icon>
        <div class="cap-text"><span class="cap-name">LunaTV 站长配置</span><span class="cap-desc">明文 JSON 或 Base58 密文</span></div>
      </div>
      <p class="aside-subhead">同步时跳过</p>
      <div class="cap-row no">
        <n-icon :size="14"><RemoveOutline /></n-icon>
        <div class="cap-text"><span class="cap-name">csp_ 系列 jar 爬虫源</span></div>
      </div>
      <div class="cap-row no">
        <n-icon :size="14"><RemoveOutline /></n-icon>
        <div class="cap-text"><span class="cap-name">需网页嗅探的 type 3 源</span></div>
      </div>
      <div class="cap-row no">
        <n-icon :size="14"><RemoveOutline /></n-icon>
        <div class="cap-text"><span class="cap-name">type 4 源</span></div>
      </div>
      <p class="aside-note">跳过原因会写入结果明细，不会静默丢弃。</p>
    </div>
    <div class="aside-block">
      <p class="overline">同步规则</p>
      <div class="rule-row"><n-icon :size="14"><CloudOutline /></n-icon><span>点播源随「源管理」正常参与云同步。</span></div>
      <div class="rule-row"><n-icon :size="14"><CloudOfflineOutline /></n-icon><span>直播源与订阅列表仅存本机，不进云同步。</span></div>
      <div class="rule-row"><n-icon :size="14"><RefreshOutline /></n-icon><span>自动同步失败后 30 分钟重试。</span></div>
    </div>
  </div>
</template>

<style scoped>
.aside-panel { overflow: hidden; }
.aside-block { padding: 16px; border-bottom: 1px solid var(--border); }
.aside-block:last-child { border-bottom: 0; }

.overline {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
  font-family: var(--font-mono, monospace);
  font-size: 9.5px;
  letter-spacing: 0.15em;
  color: var(--text-muted);
}
.overline::after { content: ""; flex: 1; height: 1px; background: var(--border); }
.aside-title { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: var(--text-primary); }

.cap-row { display: grid; grid-template-columns: 16px 1fr; gap: 8px; align-items: start; padding: 6px 0; }
.cap-row .n-icon { margin-top: 2px; color: var(--success); }
.cap-row.no .n-icon { color: var(--text-muted); opacity: 0.8; }
.cap-text { min-width: 0; }
.cap-name { display: block; font-size: 11.5px; font-weight: 500; color: var(--text-secondary); line-height: 1.45; }
.cap-desc { display: block; margin-top: 1px; font-size: 10.5px; line-height: 1.5; color: var(--text-muted); }
.cap-row.no .cap-name { color: var(--text-muted); font-weight: 400; }

.aside-subhead {
  margin: 16px 0 4px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
  font-size: 11px;
  font-weight: 550;
  color: var(--text-secondary);
}
.aside-note { margin: 8px 0 0; font-size: 10.5px; line-height: 1.65; color: var(--text-muted); }

.rule-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 5px 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-secondary);
}
.rule-row .n-icon { margin-top: 1px; color: var(--text-muted); flex: none; }

/* 窄窗单列堆叠时两块并排（对齐设计稿 1220 档形态） */
@media (max-width: 1024px) {
  .aside-panel { display: grid; grid-template-columns: 1.15fr 1fr; }
  .aside-block { border-bottom: 0; }
  .aside-block + .aside-block { border-left: 1px solid var(--border); }
}
@media (max-width: 720px) {
  .aside-panel { grid-template-columns: 1fr; }
  .aside-block + .aside-block { border-left: 0; border-top: 1px solid var(--border); }
}
</style>