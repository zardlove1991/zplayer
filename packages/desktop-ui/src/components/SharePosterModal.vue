<!--
  SharePosterModal —— 全局分享海报弹窗（App.vue 全局挂载，useSharePoster 模块单例状态驱动）。
  结构/样式/文案移植自设计稿 share-dialog.html（契约 .zp-spec/share-dialog-contract.md §0/§2）：
  stage 全屏剧照背景 + veil + 900px 双栏 sheet（左 ShareFlipCard 翻面卡，右 panel 三行动作 +
  二维码形态开关）。kindLabel/h2/sub/qdesc/hint 全部来自契约 §0 冻结文案表（kind × mode），勿改字。
  深色默认值定义在组件根 .stage，浅色经 :global(html[data-theme='light']) 逐条覆盖变量。
-->
<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { NModal, useMessage } from 'naive-ui'
import { registerSharePosterMessageApi, useSharePoster } from '@/composables/useSharePoster'
import type { ShareKind } from '@/composables/useSharePoster'
import { formatBytes } from '@/utils/format-bytes'
import ShareFlipCard from './ShareFlipCard.vue'

const DONE_FLASH_MS = 1600

// 契约 §0 冻结文案映射表（勿改字）
const KIND_LABELS: Record<ShareKind, string> = {
  video: '影视',
  music: '音乐',
  novel: '小说',
  comic: '漫画',
}
const H2_BY_KIND: Record<ShareKind, [string, string]> = {
  video: ['把这一部', '寄给朋友'],
  comic: ['把这一部', '寄给朋友'],
  novel: ['把这一本', '寄给朋友'],
  music: ['把这份音乐', '寄给朋友'],
}
const SUB_BY_KIND: Record<ShareKind, string> = {
  video: '扫码即开，片源和进度都跟着走。',
  music: '扫码即开，歌曲和歌词都跟着走。',
  novel: '扫码即开，正文跟着走。',
  comic: '扫码即开，章节跟着走。',
}
const QDESC_LAN = '二维码指向局域网选集页：手机与电脑同一 Wi-Fi 扫码可整剧选集播放，电脑需保持 zplayer 开启。'
const QDESC_RAW = '二维码指向当前剧集的播放地址：手机扫码直接起播；部分源地址有时效，尽早扫码。'

const {
  posterModal,
  posterAction,
  posterGenerating,
  posterQrMode,
  switchPosterQrMode,
  refreshPosterQr,
  posterShareToWeixin,
  posterSave,
  posterCopyLink,
  closePosterModal,
} = useSharePoster()

registerSharePosterMessageApi(useMessage())

// ─── 文案派生（契约 §0：按 kind/mode 计算）───
const cardTag = computed(() => {
  const m = posterModal.value
  if (!m) return ''
  return m.sourceName ? `${KIND_LABELS[m.kind]} · ${m.sourceName}` : KIND_LABELS[m.kind]
})
const cardMeta = computed(() => posterModal.value?.episodeLabel || '')
const cardCaption = computed(() => (posterQrMode.value === 'raw' ? '扫码接着看' : '扫码选集'))
/** 背面提示两行（契约 §0：诚实文案，share 无 TTL，是 LRU ≤8 淘汰 + 服务可用性边界） */
const cardHints = computed(() => (posterQrMode.value === 'raw'
  ? ['播放地址可能有时效，尽早扫码', '手机与电脑连同一 Wi-Fi 时体验最佳']
  : ['手机与电脑连同一 Wi-Fi 即可打开', '电脑端 zplayer 关闭后链接失效']))
const h2Lines = computed(() => (posterModal.value ? H2_BY_KIND[posterModal.value.kind] : ['把这一部', '寄给朋友']))
const subText = computed(() => (posterModal.value ? SUB_BY_KIND[posterModal.value.kind] : ''))
const qdesc = computed(() => (posterQrMode.value === 'raw' ? QDESC_RAW : QDESC_LAN))
const copyHint = computed(() => (posterQrMode.value === 'raw' ? '有时效' : '同一 Wi-Fi'))
const sizeHint = computed(() => {
  const m = posterModal.value
  return m ? formatBytes(Math.round(m.dataUrl.length * 3 / 4)) : ''
})

// ─── 忙碌/禁用：三行按钮与开关同一守卫（契约 §2），busy 标签只对微信行 ───
const rowsDisabled = computed(() => !!posterAction.value || posterGenerating.value)
const refreshDisabled = computed(() => posterGenerating.value || !!posterAction.value)
const weixinLabel = computed(() => (posterAction.value === 'weixin' ? '处理中…' : '分享到微信'))

// ─── 行内完成态：save/copy-link 成功后 .is-done 闪 1.6s（本地 ref + timer，卸载/换稿清理）───
const saveDone = ref(false)
const copyDone = ref(false)
let saveDoneTimer: ReturnType<typeof setTimeout> | undefined
let copyDoneTimer: ReturnType<typeof setTimeout> | undefined

function flashSaveDone() {
  saveDone.value = true
  clearTimeout(saveDoneTimer)
  saveDoneTimer = setTimeout(() => {
    saveDone.value = false
  }, DONE_FLASH_MS)
}
function flashCopyDone() {
  copyDone.value = true
  clearTimeout(copyDoneTimer)
  copyDoneTimer = setTimeout(() => {
    copyDone.value = false
  }, DONE_FLASH_MS)
}
function clearDoneFlash() {
  clearTimeout(saveDoneTimer)
  clearTimeout(copyDoneTimer)
  saveDoneTimer = undefined
  copyDoneTimer = undefined
  saveDone.value = false
  copyDone.value = false
}
watch(posterModal, clearDoneFlash)
onUnmounted(clearDoneFlash)

// ─── 背景剧照加载失败隐藏（@error 无重试路径，换稿时复位）───
const bgFailed = ref(false)
watch(() => posterModal.value?.coverUrl, () => {
  bgFailed.value = false
})

function handleUpdateShow(v: boolean) {
  if (!v) closePosterModal()
}

/** 全视口 .stage 盖住 n-modal 蒙层，mask-click 成死路——点 stage/背景图/veil（sheet 外）
 *  必须自行关弹窗，还原设计稿「点舞台空白处关闭」；点 sheet 内部不关。 */
function onStageClick(e: MouseEvent) {
  if ((e.target as HTMLElement).closest('.sheet')) return
  closePosterModal()
}
function handleWeixin() {
  void posterShareToWeixin()
}
async function handleSave() {
  if (await posterSave()) flashSaveDone()
}
async function handleCopyLink() {
  if (await posterCopyLink()) flashCopyDone()
}
</script>

<template>
  <n-modal
    :show="!!posterModal"
    :auto-focus="false"
    @update:show="handleUpdateShow"
    @mask-click="closePosterModal"
  >
    <div v-if="posterModal" class="stage" @click="onStageClick">
      <img
        v-show="!bgFailed"
        class="stage-bg"
        :src="posterModal.coverUrl"
        alt=""
        aria-hidden="true"
        @error="bgFailed = true"
      >
      <div class="stage-veil" aria-hidden="true" />

      <section class="sheet" role="dialog" aria-modal="true" aria-labelledby="sp-sheet-title">
        <p class="kick">分享海报</p>
        <button
          class="mclose"
          type="button"
          aria-label="关闭"
          @click="closePosterModal"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6.5 6.5 11 11M17.5 6.5l-11 11" /></g></svg>
        </button>

        <div class="pwrap">
          <ShareFlipCard
            :title="posterModal.title"
            :tag="cardTag"
            :meta="cardMeta"
            :caption="cardCaption"
            :hints="cardHints"
            :qr="posterModal.qrDataUrl"
            :cover-url="posterModal.coverUrl"
            :refresh-disabled="refreshDisabled"
            @refresh="refreshPosterQr"
          />
        </div>

        <div class="panel">
          <div class="phead">
            <h2 id="sp-sheet-title">
              {{ h2Lines[0] }}<br>{{ h2Lines[1] }}
            </h2>
            <p class="sub">{{ subText }}</p>
          </div>

          <div class="list">
            <button
              class="r r-primary"
              type="button"
              :disabled="rowsDisabled"
              @click="handleWeixin"
            >
              <span class="tile">
                <svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 12.2c0 3.7-3.6 6.7-8 6.7-1 0-2-.15-2.9-.43L5 20.2l1.1-3.2c-1.1-1.2-1.7-2.9-1.7-4.8 0-3.7 3.6-6.7 8-6.7s8.1 3 8.1 6.7z" /><path d="M8.6 12.1h.01M12.4 12.1h.01M16.2 12.1h.01" /></g></svg>
              </span>
              <span class="lb">{{ weixinLabel }}</span>
            </button>
            <button
              class="r"
              type="button"
              :class="{ 'is-done': saveDone }"
              :disabled="rowsDisabled"
              @click="handleSave"
            >
              <span class="tile">
                <svg v-if="saveDone" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="m5.5 12.5 4.3 4.3L18.7 8" /></svg>
                <svg v-else viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2.4" /><circle cx="9" cy="10" r="1.6" /><path d="m4.5 17 4.6-4.2 3.4 3 2.7-2.4 4.3 3.9" /></g></svg>
              </span>
              <span class="lb">{{ saveDone ? '已保存' : '保存海报' }}</span>
              <span class="hint">PNG · {{ sizeHint }}</span>
            </button>
            <button
              class="r"
              type="button"
              :class="{ 'is-done': copyDone }"
              :disabled="rowsDisabled"
              @click="handleCopyLink"
            >
              <span class="tile">
                <svg v-if="copyDone" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="m5.5 12.5 4.3 4.3L18.7 8" /></svg>
                <svg v-else viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10.6 13.4a3.6 3.6 0 0 0 5.1 0l3-3a3.6 3.6 0 0 0-5.1-5.1l-1.5 1.5" /><path d="M13.4 10.6a3.6 3.6 0 0 0-5.1 0l-3 3a3.6 3.6 0 0 0 5.1 5.1l1.5-1.5" /></g></svg>
              </span>
              <span class="lb">{{ copyDone ? '已复制' : '复制播放链接' }}</span>
              <span class="hint">{{ copyHint }}</span>
            </button>
          </div>

          <div class="qopt">
            <div class="qrow">
              <span class="t">二维码改用播放地址</span>
              <button
                class="switch"
                type="button"
                role="switch"
                :aria-checked="posterQrMode === 'raw'"
                aria-label="二维码改用播放地址"
                :disabled="rowsDisabled"
                @click="switchPosterQrMode"
              >
                <i />
              </button>
            </div>
            <p class="qdesc">{{ qdesc }}</p>
            <p class="spec">竖版海报 · 1080 × 1620 · PNG</p>
          </div>
        </div>
      </section>
    </div>
  </n-modal>
</template>

<style scoped>
/* 移植自设计稿 share-dialog.html（stage/sheet/kick/mclose/panel/list/r/qopt 段）。
   数值/选择器/动画与设计稿一字不改；设计稿硬编码色收进 --sd-* 变量表，
   深色默认值定义在组件根 .stage，浅色经 :global(html[data-theme='light']) 逐条覆盖。 */
.stage {
  --sd-font-serif: 'Songti SC', 'Noto Serif SC', 'Source Han Serif SC', 'STSong', SimSun, serif;
  --sd-font-mono: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, monospace;
  --sd-shadow: 0 50px 100px rgba(0, 0, 0, .7);
  --sd-fg: #f2f4f8;
  --sd-bg-filter: brightness(.42) saturate(1.12);
  --sd-bg-opacity: .9;
  --sd-veil: radial-gradient(70% 50% at 22% 45%, rgba(76, 97, 232, .16), transparent 70%),
    radial-gradient(60% 60% at 80% 20%, rgba(12, 16, 26, .5), transparent 70%),
    linear-gradient(180deg, rgba(7, 9, 13, .86), rgba(7, 9, 13, .72) 40%, rgba(7, 9, 13, .92));
  --sd-sheet-bg: linear-gradient(165deg, #131824 0%, #0d1118 46%, #090c11 100%);
  --sd-sheet-border: rgba(255, 255, 255, .085);
  --sd-sheet-highlight: linear-gradient(180deg, rgba(255, 255, 255, .055), transparent 22%);
  --sd-kick: #96a0b0;
  --sd-kick-line: rgba(255, 255, 255, .22);
  --sd-close: #8b94a4;
  --sd-close-hover-bg: rgba(255, 255, 255, .07);
  --sd-close-hover-fg: #f2f4f8;
  --sd-sub: #8b94a4;
  --sd-accent: #4c61e8;
  --sd-accent-hover: #5f72f2;
  --sd-accent-soft: rgba(86, 104, 240, .16);
  --sd-r-bg: rgba(255, 255, 255, .025);
  --sd-r-border: rgba(255, 255, 255, .07);
  --sd-r-hover-bg: rgba(255, 255, 255, .06);
  --sd-r-hover-border: rgba(255, 255, 255, .16);
  --sd-tile-bg: rgba(255, 255, 255, .06);
  --sd-tile-fg: #cdd5e3;
  --sd-lb: #e8ecf4;
  --sd-hint: #828d9e;
  --sd-primary-shadow: 0 14px 30px -10px rgba(76, 97, 232, .65);
  --sd-primary-hint: rgba(255, 255, 255, .75);
  --sd-done-bg: rgba(86, 104, 240, .16);
  --sd-done-border: rgba(124, 140, 255, .42);
  --sd-done-tile-bg: rgba(124, 140, 255, .2);
  --sd-done-tile-fg: #c9d2ff;
  --sd-done-lb: #dfe4ff;
  --sd-done-hint: #a9b5ff;
  --sd-border: #1e242f;
  --sd-qrow-t: #c6cede;
  --sd-switch-bg: #232a37;
  --sd-switch-border: #2d3644;
  --sd-switch-knob: #7d8798;
  --sd-switch-knob-shadow: none;
  --sd-qdesc: #828d9e;
  --sd-spec: #74808f;

  position: relative;
  width: 100vw;
  height: 100vh;
  display: grid;
  place-items: center;
  padding: 32px;
  overflow: hidden;
}
.stage-bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 30%;
  filter: var(--sd-bg-filter);
  opacity: var(--sd-bg-opacity);
}
.stage-veil {
  position: absolute;
  inset: 0;
  background: var(--sd-veil);
}
.sheet {
  position: relative;
  width: min(900px, 100%);
  border-radius: 22px;
  padding: 26px 30px 28px;
  background: var(--sd-sheet-bg);
  border: 1px solid var(--sd-sheet-border);
  box-shadow: var(--sd-shadow);
  display: grid;
  grid-template-columns: 322px minmax(0, 1fr);
  grid-template-rows: auto 1fr;
  column-gap: 46px;
  row-gap: 20px;
  animation: in .3s cubic-bezier(.2, .8, .3, 1) both;
}
.sheet::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 22px;
  pointer-events: none;
  background: var(--sd-sheet-highlight);
}
@keyframes in {
  from {
    opacity: 0;
    transform: translateY(12px) scale(.985);
  }
}
.kick {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0;
  font-size: 10px;
  letter-spacing: .22em;
  color: var(--sd-kick);
  padding-right: 40px;
}
.kick::before {
  content: '';
  width: 18px;
  height: 1px;
  background: var(--sd-kick-line);
}
.mclose {
  position: absolute;
  right: 18px;
  top: 18px;
  z-index: 5;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  padding: 0;
  color: var(--sd-close);
  cursor: pointer;
  transition: background .15s, color .15s;
}
.mclose:hover {
  background: var(--sd-close-hover-bg);
  color: var(--sd-close-hover-fg);
}
.mclose svg {
  width: 18px;
  height: 18px;
}
.pwrap {
  grid-row: 2;
  position: relative;
  align-self: start;
  padding-left: 2px;
}
.panel {
  grid-row: 2;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-width: 0;
  padding-top: 2px;
}
.phead {
  padding-top: 2px;
}
.panel h2 {
  margin: 0;
  font-family: var(--sd-font-serif);
  font-size: 32px;
  line-height: 1.2;
  font-weight: 700;
  letter-spacing: .01em;
  color: var(--sd-fg);
}
.panel .sub {
  margin: 9px 0 0;
  font-size: 12.5px;
  color: var(--sd-sub);
  max-width: 36ch;
}
.list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.r {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 52px;
  padding: 0 14px 0 10px;
  border-radius: 12px;
  text-align: left;
  border: 1px solid var(--sd-r-border);
  background: var(--sd-r-bg);
  color: inherit;
  font: inherit;
  cursor: pointer;
  transition: background .15s, border-color .15s, transform .12s;
}
.r:hover {
  background: var(--sd-r-hover-bg);
  border-color: var(--sd-r-hover-border);
}
.r:active {
  transform: translateY(1px);
}
.r:disabled {
  opacity: .6;
  cursor: default;
}
.r:focus-visible,
.mclose:focus-visible,
.switch:focus-visible {
  outline: 2px solid var(--sd-accent);
  outline-offset: 3px;
}
.list .r {
  animation: rowIn .36s cubic-bezier(.2, .8, .3, 1) both;
}
.list .r:nth-child(1) {
  animation-delay: .06s;
}
.list .r:nth-child(2) {
  animation-delay: .11s;
}
.list .r:nth-child(3) {
  animation-delay: .16s;
}
@keyframes rowIn {
  from {
    opacity: 0;
    transform: translateY(7px);
  }
}
.r .tile {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  flex: none;
  background: var(--sd-tile-bg);
  color: var(--sd-tile-fg);
}
.tile svg {
  width: 16px;
  height: 16px;
}
.r .lb {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--sd-lb);
  white-space: nowrap;
}
.r .hint {
  margin-left: auto;
  font-size: 11px;
  color: var(--sd-hint);
  white-space: nowrap;
}
.r-primary {
  background: var(--sd-accent);
  border-color: transparent;
  box-shadow: var(--sd-primary-shadow);
}
.r-primary .tile {
  background: rgba(255, 255, 255, .18);
  color: #fff;
}
.r-primary .lb {
  color: #fff;
}
.r-primary .hint {
  color: var(--sd-primary-hint);
}
.r-primary:hover {
  background: var(--sd-accent-hover);
  border-color: transparent;
}
.r.is-done {
  background: var(--sd-done-bg);
  border-color: var(--sd-done-border);
}
.r.is-done .tile {
  background: var(--sd-done-tile-bg);
  color: var(--sd-done-tile-fg);
}
.r.is-done .lb {
  color: var(--sd-done-lb);
}
.r.is-done .hint {
  color: var(--sd-done-hint);
}
.qopt {
  padding-top: 0;
}
.qrow {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 1px 0 2px;
  border-top: 1px solid var(--sd-border);
}
.qrow .t {
  font-size: 12.5px;
  color: var(--sd-qrow-t);
}
.switch {
  width: 38px;
  height: 22px;
  border-radius: 999px;
  background: var(--sd-switch-bg);
  border: 1px solid var(--sd-switch-border);
  position: relative;
  flex: none;
  margin-left: auto;
  padding: 0;
  cursor: pointer;
  transition: background .18s, border-color .18s;
}
.switch i {
  position: absolute;
  left: 2px;
  top: 50%;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--sd-switch-knob);
  transform: translateY(-50%);
  transition: left .18s, background .18s;
  box-shadow: var(--sd-switch-knob-shadow);
}
.switch[aria-checked='true'] {
  background: var(--sd-accent);
  border-color: var(--sd-accent);
}
.switch[aria-checked='true'] i {
  left: 18px;
  background: #fff;
}
.switch:disabled {
  opacity: .6;
  cursor: default;
}
.qdesc {
  margin: 8px 0 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--sd-qdesc);
  max-width: 40ch;
}
.spec {
  margin: 14px 0 0;
  font: 500 10.5px var(--sd-font-mono);
  letter-spacing: .03em;
  color: var(--sd-spec);
}

/* 浅色主题：设计稿 [data-theme="light"] 各规则逐条转变量覆盖。
   注意：:global(...) 只能整体包裹 —— `:global(html[data-theme='light']) .stage`
   前缀形式会被 Vue scoped 编译丢弃 .stage 后代段（实测），整段包裹才产出有效选择器。 */
:global(html[data-theme='light'] .stage) {
  --sd-shadow: 0 40px 90px rgba(22, 36, 66, .18);
  --sd-fg: #0d1117;
  --sd-bg-filter: brightness(1.5) saturate(.55) contrast(.95);
  --sd-bg-opacity: .45;
  --sd-veil: radial-gradient(70% 50% at 22% 45%, rgba(76, 97, 232, .10), transparent 70%),
    radial-gradient(60% 60% at 80% 20%, rgba(255, 255, 255, .55), transparent 70%),
    linear-gradient(180deg, rgba(238, 241, 246, .92), rgba(238, 241, 246, .78) 40%, rgba(238, 241, 246, .96));
  --sd-sheet-bg: linear-gradient(168deg, #ffffff, #fdfefe 44%, #f6f8fc);
  --sd-sheet-border: rgba(18, 28, 48, .09);
  --sd-sheet-highlight: linear-gradient(180deg, rgba(255, 255, 255, .95), transparent 20%);
  --sd-kick: #6c7788;
  --sd-kick-line: rgba(18, 28, 48, .2);
  --sd-close: #6b7686;
  --sd-close-hover-bg: rgba(16, 24, 40, .06);
  --sd-close-hover-fg: #12161f;
  --sd-sub: #5c6676;
  --sd-accent-soft: rgba(76, 97, 232, .10);
  --sd-r-bg: #f8fafd;
  --sd-r-border: #dfe5ef;
  --sd-r-hover-bg: #eef2f9;
  --sd-r-hover-border: #cbd5e6;
  --sd-tile-bg: #e9eef8;
  --sd-tile-fg: #46536b;
  --sd-lb: #19202e;
  --sd-hint: #66717f;
  --sd-primary-shadow: 0 14px 26px -12px rgba(76, 97, 232, .55);
  --sd-primary-hint: rgba(255, 255, 255, .78);
  --sd-done-bg: rgba(76, 97, 232, .08);
  --sd-done-border: rgba(76, 97, 232, .34);
  --sd-done-tile-bg: rgba(76, 97, 232, .13);
  --sd-done-tile-fg: #3b4ed0;
  --sd-done-lb: #26347a;
  --sd-done-hint: #4a5aa8;
  --sd-border: #e1e6ef;
  --sd-qrow-t: #3d4759;
  --sd-switch-bg: #c9d2e1;
  --sd-switch-border: #bcc6d8;
  --sd-switch-knob: #ffffff;
  --sd-switch-knob-shadow: 0 1px 3px rgba(22, 36, 66, .35);
  --sd-qdesc: #66717f;
  --sd-spec: #626c7c;
}

/* 窄窗单栏（设计稿 max-width:900px 形态）：固定 322px 卡列放不下时塌成单栏，
   卡片限宽居中；行标签已 nowrap，窄列下 hint 靠右仍可读。 */
@media (max-width: 900px) {
  .stage { padding: 16px; overflow: auto; align-items: start }
  .sheet { grid-template-columns: 1fr; row-gap: 22px; padding: 22px; width: min(420px, 100%) }
  .pwrap { max-width: 300px; margin: 0 auto; width: 100% }
  .panel h2 { font-size: 26px }
}
</style>
