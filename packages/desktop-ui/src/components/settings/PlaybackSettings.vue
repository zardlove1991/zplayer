<!-- 播放设置 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { NButton, NInput, NInputNumber, NSelect, NSlider, NSwitch } from 'naive-ui'
import { ref } from 'vue'
import { usePlayerStore, useIntroSkipStore } from '@zplayer/shared/video'
import { useSettingStore } from '@zplayer/shared/video'
import { validateShieldPattern } from '@zplayer/shared/danmaku'
import type { DanmakuShieldRule } from '@zplayer/shared/danmaku'

defineOptions({ name: 'PlaybackSettings' })

const playerStore = usePlayerStore()
const introSkipStore = useIntroSkipStore()
const settingStore = useSettingStore()

// ── 弹幕治理（批次 B）：屏蔽规则 + 重复合并 ──
const shieldRuleError = ref('')
const shieldKindOptions = [
  { label: '文本', value: 'text' },
  { label: '正则', value: 'regex' },
]

function addShieldRule() {
  shieldRuleError.value = ''
  playerStore.danmakuShieldRules.push({
    id: `dml-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    pattern: '',
    kind: 'text',
    enabled: true,
  })
}

function removeShieldRule(id: string) {
  shieldRuleError.value = ''
  playerStore.danmakuShieldRules = playerStore.danmakuShieldRules.filter(r => r.id !== id)
}

/** 行失焦校验：正则非法就地提示（不阻断编辑，条目保留待改；空行由匹配器直接跳过） */
function validateShieldRuleRow(rule: DanmakuShieldRule) {
  if (!rule.pattern.trim()) {
    shieldRuleError.value = ''
    return
  }
  shieldRuleError.value = validateShieldPattern(rule.pattern, rule.kind) ?? ''
}

function formatSkipMeta(item: { head?: number; tail?: number }): string {
  const parts: string[] = []
  if (item.head != null && item.head > 0) parts.push(`头 ${fmtMarkTime(item.head)}`)
  if (item.tail != null && item.tail > 0) parts.push(`尾 -${fmtMarkTime(item.tail)}`)
  return parts.length ? `手动标记（${parts.join(' / ')}）` : '空记录'
}

function fmtMarkTime(s: number): string {
  return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">播放设置</h2>

    <section class="setting-section">
      <h3 class="section-title">播放页快捷键</h3>
      <div class="hotkey-grid">
        <span class="hotkey-key">Space</span><span class="hotkey-desc">播放 / 暂停</span>
        <span class="hotkey-key">← / →</span><span class="hotkey-desc">快退 / 快进 10 秒</span>
        <span class="hotkey-key">↑ / ↓</span><span class="hotkey-desc">音量 ±10%</span>
        <span class="hotkey-key">F</span><span class="hotkey-desc">全屏</span>
        <span class="hotkey-key">S</span><span class="hotkey-desc">截图（当前帧存 PNG）</span>
        <span class="hotkey-key">P</span><span class="hotkey-desc">画中画</span>
        <span class="hotkey-key">A</span><span class="hotkey-desc">AB 循环（设 A → 设 B → 取消）</span>
        <span class="hotkey-key">, / .</span><span class="hotkey-desc">逐帧后退 / 前进</span>
        <span class="hotkey-key">[ / ]</span><span class="hotkey-desc">字幕延迟 ±500ms</span>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">播放行为</h3>
      <div class="set-row">
        <span class="set-text">自动播放下一集</span>
        <n-switch v-model:value="playerStore.autoPlayNext" />
      </div>
      <div class="set-row">
        <span class="set-text">过滤视频广告（ffzy/feifei/量子资源）</span>
        <n-switch v-model:value="playerStore.adStripEnabled" />
      </div>
      <div v-if="playerStore.adStripEnabled" class="set-row">
        <span class="set-text">实验性：通用广告过滤（未知源）</span>
        <n-switch v-model:value="playerStore.adStripGenericEnabled" />
      </div>
      <div v-if="playerStore.adStripEnabled && playerStore.adStripGenericEnabled" class="set-hint" style="margin: -4px 0 8px 0; font-size: 12px;">
          对未知源按 discontinuity 分组统计过滤贴片广告（须有严格过半时长的主导内容块才判定，防误删）。已知源（ffzy/feifei/量子）仍走精确签名链不受影响；中插广告形态不判定（保守取舍）。
      </div>
      <div class="set-hint" style="margin: -4px 0 8px 0; font-size: 12px;">
          关闭时不过滤注入广告段, 避免 ffzy 资源在 strip 后 hls.js 跨边界偶发画面冻结。开启后去掉广告但部分剧集可能短暂卡顿, 可随时切换。
      </div>
      <div class="set-row">
        <span class="set-text">优先播放本地缓存</span>
        <n-switch v-model:value="settingStore.preferCache" />
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">外挂字幕</h3>
      <div class="set-row">
        <span class="set-text">字幕字号（px）</span>
        <div class="slider-wrap">
          <n-slider v-model:value="playerStore.subtitleFontSize" :min="12" :max="48" :step="2" style="width: 160px;" />
          <span class="set-val">{{ playerStore.subtitleFontSize }}px</span>
        </div>
      </div>
      <div class="set-row">
        <span class="set-text">默认延迟（ms，正值延后）</span>
        <n-input-number v-model:value="playerStore.subtitleDelayMs" :step="100" style="width: 140px;" />
      </div>
      <div class="set-row">
        <span class="set-text">OpenSubtitles API key</span>
        <div class="row-right">
          <n-input
            v-model:value="playerStore.opensubtitlesApiKey"
            type="password"
            show-password-on="click"
            placeholder="opensubtitles.com 申请"
            clearable
            style="width: 260px;"
          />
        </div>
      </div>
      <div class="set-row">
        <span class="set-text">ASSRT token</span>
        <div class="row-right">
          <n-input
            v-model:value="playerStore.assrtToken"
            type="password"
            show-password-on="click"
            placeholder="assrt.net 申请"
            clearable
            style="width: 260px;"
          />
        </div>
      </div>
      <div class="set-hint">字幕入口在播放器右上角「字幕」按钮或播放器右键菜单；快捷键 [ ] 调整延迟。未配置 key 时在线搜索不显示对应源。</div>
      <div class="set-row">
        <span class="set-text">识图 API key（Google Vision）</span>
        <div class="row-right">
          <n-input
            v-model:value="playerStore.identifyVisionApiKey"
            type="password"
            show-password-on="click"
            placeholder="console.cloud.google.com 申请（可选）"
            clearable
            style="width: 260px;"
          />
        </div>
      </div>
      <div class="set-hint">截图面板「识图」按钮：动画场景走 trace.moe（免 key）；影视/通用画面走 Google Vision WEB_DETECTION（需此 key，免费额度约 1000 次/月）。不填则只识别动画。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">弹幕</h3>
      <div class="set-row">
        <span class="set-text">启用弹幕</span>
        <n-switch v-model:value="playerStore.danmakuEnabled" />
      </div>
      <div class="set-row">
        <span class="set-text">弹幕 API 地址</span>
        <div class="row-right">
          <n-input v-model:value="playerStore.danmakuApi" placeholder="https://fc.lyz05.cn" clearable style="width: 260px;" />
        </div>
      </div>
      <div class="set-hint">三级 fallback:内嵌(资源站 m3u8 自带,仅 API 留空时尝试)→ 远程(填公共端点如 fc.lyz05.cn,兼容弹弹 play 协议 v2)→ 本地(localStorage 单机,自己发过的才有)。</div>
      <div class="set-row">
        <span class="set-text">弹幕昵称</span>
        <div class="row-right">
          <n-input v-model:value="playerStore.danmakuUserId" placeholder="观众" clearable style="width: 160px;" />
        </div>
      </div>
      <div class="set-hint">API 留空时使用本地弹幕，填写 DPlayer v3 兼容地址后多端共享；以 /v3/ 结尾也会自动兼容。</div>

      <div class="set-row">
        <span class="set-text">合并重复弹幕</span>
        <n-switch v-model:value="playerStore.danmakuMergeEnabled" />
      </div>
      <div v-if="playerStore.danmakuMergeEnabled" class="set-row">
        <span class="set-text">合并时间窗（秒）</span>
        <div class="row-right">
          <n-input-number v-model:value="playerStore.danmakuMergeWindowSeconds" :min="1" :max="120" size="small" style="width: 130px;" />
        </div>
      </div>
      <div class="set-hint">时间窗内同一句弹幕（忽略全角/半角、空格标点与叠字差异）合并为「第一条 x N」置顶显示。</div>

      <div class="set-row">
        <span class="set-text">屏蔽规则</span>
        <div class="row-right">
          <n-button size="small" dashed @click="addShieldRule">添加规则</n-button>
        </div>
      </div>
      <div v-for="rule in playerStore.danmakuShieldRules" :key="rule.id" class="set-row" style="gap: 8px;">
        <n-input v-model:value="rule.pattern" placeholder="要屏蔽的内容" size="small" style="flex: 1;" @blur="validateShieldRuleRow(rule)" />
        <div class="row-right" style="display: flex; align-items: center; gap: 8px;">
          <n-select v-model:value="rule.kind" size="small" :options="shieldKindOptions" style="width: 92px;" />
          <n-switch v-model:value="rule.enabled" size="small" />
          <n-button size="small" quaternary type="error" @click="removeShieldRule(rule.id)">删除</n-button>
        </div>
      </div>
      <div v-if="shieldRuleError" class="set-hint" style="color: #e5484d;">{{ shieldRuleError }}</div>
      <div class="set-hint">文本 = 不区分大小写的子串匹配；正则 = JS 正则（自动加 i 标志，≤128 字符，保持结构简单——嵌套量词如 (a+)+ 遇到恶意长弹幕会卡顿）。规则与开关在下一次打开播放页时生效。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">跳过片头片尾</h3>
      <div class="set-row">
        <span class="set-text">自动跳过</span>
        <n-switch v-model:value="playerStore.autoSkipIntroOutro" />
      </div>
      <div class="set-row">
        <span class="set-text">快速跳过秒数</span>
        <div class="slider-wrap">
          <n-slider v-model:value="playerStore.quickSkipSeconds" :min="10" :max="180" :step="5" :disabled="!playerStore.autoSkipIntroOutro" style="width: 160px;" />
          <span class="set-val">{{ playerStore.quickSkipSeconds }}s</span>
        </div>
      </div>
      <details class="set-advanced">
        <summary>默认值（没学习过的番）</summary>
        <div class="set-row">
          <span class="set-text">跳过片头</span>
          <div class="slider-wrap">
            <n-slider v-model:value="playerStore.skipHeadSeconds" :min="0" :max="180" :step="5" :disabled="!playerStore.autoSkipIntroOutro" style="width: 160px;" />
            <span class="set-val">{{ playerStore.skipHeadSeconds }}s</span>
          </div>
        </div>
        <div class="set-row">
          <span class="set-text">跳过片尾</span>
          <div class="slider-wrap">
            <n-slider v-model:value="playerStore.skipEndSeconds" :min="0" :max="180" :step="5" :disabled="!playerStore.autoSkipIntroOutro" style="width: 160px;" />
            <span class="set-val">{{ playerStore.skipEndSeconds }}s</span>
          </div>
        </div>
      </details>
      <details class="set-advanced">
        <summary>跳过数据管理（{{ introSkipStore.items.length }} 部）</summary>
        <div v-if="introSkipStore.items.length">
          <div v-for="item in introSkipStore.items" :key="item.id" class="set-row">
            <span class="set-text">{{ item.id }}</span>
            <div class="row-right">
              <span class="set-val">{{ formatSkipMeta(item) }}</span>
              <n-button size="tiny" quaternary type="error" @click="introSkipStore.removeSkip(item.id)">删除</n-button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-text"></span>
            <n-button size="small" quaternary type="error" @click="introSkipStore.clearSkips()">清空全部</n-button>
          </div>
        </div>
        <div v-else class="set-hint" style="padding: 8px 0;">暂无数据（在播放器右键「标记片头/片尾」或点击跳过按钮后生成）</div>
      </details>
      <div class="set-hint">在播放器画面上右键 →「标记片头 / 标记片尾」，把当前播放位置记为该片每一集的片头结束点/片尾开始点；也可以点播放器里的跳过按钮自动记忆。下方默认值只在没有任何标记时生效。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">默认倍速</h3>
      <div class="rate-row">
        <n-button
          v-for="rate in [0.5, 0.75, 1, 1.25, 1.5, 2]"
          :key="rate"
          size="small"
          :type="playerStore.defaultPlaybackRate === rate ? 'primary' : 'default'"
          @click="playerStore.defaultPlaybackRate = rate"
        >
          {{ rate }}x
        </n-button>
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
.set-val { font-size: 13px; color: var(--text-secondary); font-weight: 500; font-variant-numeric: tabular-nums; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.slider-wrap { display: flex; align-items: center; gap: 12px; }
.row-right { display: flex; align-items: center; gap: 12px; }
.rate-row { display: flex; gap: 8px; flex-wrap: wrap; }

.hotkey-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 16px;
  align-items: center;
  max-width: 420px;
}
.hotkey-key {
  font-family: ui-monospace, monospace;
  font-size: 12px;
  color: var(--text-primary);
  background: var(--bg-active);
  border-radius: 4px;
  padding: 2px 8px;
  text-align: center;
  white-space: nowrap;
}
.hotkey-desc { font-size: 12px; color: var(--text-secondary); }

/* 折叠的默认值 */
.set-advanced {
  margin-top: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 12px;
  background: var(--bg-elevated);
}
.set-advanced > summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--text-secondary);
  font-weight: 500;
  list-style: none;
}
.set-advanced > summary::-webkit-details-marker { display: none; }
.set-advanced > summary::before {
  content: '▸ ';
  display: inline-block;
  transition: transform 0.15s;
}
.set-advanced[open] > summary::before { transform: rotate(90deg); }
.set-advanced .set-row:first-of-type { margin-top: 10px; }
.set-advanced .set-row { padding: 8px 0; }
</style>
