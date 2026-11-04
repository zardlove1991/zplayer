<script setup lang="ts">
/**
 * 听书模式底栏（TTS 控制室）—— 原 FooterPlayer 内嵌 ~180 行 TTS 控制段的整体搬运
 * （2026-10 播放链收编，照 components/settings/ section 组件惯例拆分）。
 * FooterPlayer 只留音乐条 + 挂载点（v-if="ttsActive" 切换），本组件 own 全部
 * TTS 交互：播放/停止、语速、引擎/音色选择、分声听书 popover。
 * 视觉零变化（纯搬运）：根节点沿用 .footer-player 布局类，共用的底栏布局样式
 * 在本组件与 FooterPlayer 各有一份 scoped 副本，改一处需同步另一处。
 */
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon, NButton, NSelect, NPopover, NSwitch, NInput } from 'naive-ui'
import { StopOutline, HeadsetOutline, CloseOutline } from '@vicons/ionicons5'
import { useNovelTtsGlobal, useNovelSettingStore, type NovelTtsEngineName, type SpeakerKind } from '@zplayer/shared/novel'
import { pauseOthers } from '@/composables/media-session'
import { MorphIcon } from 'morphicons/vue'

// Play / Pause 用 SVG path（d 字符串）喂给 MorphIcon——与 FooterPlayer 音乐条同款
// （morphicons spring 形变 ▶ ↔ ⏸），路径常量与共用样式一样是拆分副本，改需同步。
const PLAY_ICON_D = 'M6 4l14 8-14 8V4z'
const PAUSE_ICON_D = 'M6 4h4v16H6zM14 4h4v16h-4z'

const tts = useNovelTtsGlobal()
const ttsPlaying = computed(() => tts.isPlaying.value && !tts.isPaused.value)
const ttsMeta = computed(() => tts.context.value?.getMeta?.() ?? null)
const ttsParagraph = computed(() => tts.currentParagraph.value)
const ttsTotal = computed(() => tts.totalParagraphs.value)

const ttsProgressPercent = computed(() => {
  const total = ttsTotal.value
  if (!total) return 0
  return Math.round(Math.min(100, Math.max(0, ((ttsParagraph.value + 1) / total) * 100)))
})

const RATES = [0.75, 1, 1.25, 1.5, 2]
const rateText = computed(() => String(tts.rate.value).replace(/\.?0+$/, '') + 'x')
function cycleRate() {
  let idx = RATES.indexOf(tts.rate.value)
  if (idx < 0) {
    // 持久化的非标准倍速：先归一化到最近档位，避免直接跳 0.75x
    const nearest = RATES.reduce((best, r) =>
      Math.abs(r - tts.rate.value) < Math.abs(best - tts.rate.value) ? r : best, RATES[0])
    idx = RATES.indexOf(nearest)
  }
  tts.setRate(RATES[(idx + 1) % RATES.length])
}

const TTS_ENGINES: Array<{ label: string, value: NovelTtsEngineName }> = [
  { label: '在线', value: 'edge' },
  { label: '本地', value: 'web-speech' },
]
const ttsEngineModel = computed({
  get: () => tts.engineName.value,
  set: (val: NovelTtsEngineName) => tts.switchEngine(val),
})
const voiceOptions = computed(() => tts.voices.value.map(v => ({
  label: v.lang.toLowerCase().startsWith('zh') ? v.name : `${v.name} (${v.lang})`,
  value: v.id,
})))
const ttsVoiceModel = computed({
  get: () => tts.voiceId.value,
  set: (val: string) => tts.setVoice(val),
})

// ── 分声听书（多角色音色）：旁白用主语音，对话按男/女/童分声（仅 Edge 引擎生效）──
const novelSettingStore = useNovelSettingStore()
const ttsMultiVoiceModel = computed({
  get: () => novelSettingStore.ttsMultiVoice,
  set: (val: boolean) => tts.setMultiVoice(val),
})
const speakerVoiceModel = (kind: SpeakerKind) => computed({
  get: () => kind === 'male'
    ? novelSettingStore.ttsVoiceMale
    : kind === 'female' ? novelSettingStore.ttsVoiceFemale : novelSettingStore.ttsVoiceChild,
  set: (val: string) => tts.setSpeakerVoice(kind, val),
})
const ttsMaleVoiceModel = speakerVoiceModel('male')
const ttsFemaleVoiceModel = speakerVoiceModel('female')
const ttsChildVoiceModel = speakerVoiceModel('child')
// 角色音色手动指定（优先于章节自动性别学习；点 ✕ 移除）
const SPEAKER_KIND_OPTIONS: Array<{ label: string, value: SpeakerKind }> = [
  { label: '男', value: 'male' },
  { label: '女', value: 'female' },
  { label: '童', value: 'child' },
]
const newOverrideName = ref('')
function addSpeakerOverride() {
  const name = newOverrideName.value.trim()
  if (!name) return
  tts.setSpeakerOverride(name, 'male')
  newOverrideName.value = ''
}

function toggleTtsPlay() {
  if (tts.isPlaying.value || tts.isPaused.value) {
    tts.toggle()
    return
  }
  // 开始听书前音乐让位：走播放仲裁规则表（'tts' 行 → music pause），不再直掐
  // player.engine —— 引擎暂停 + store / MediaSession 同步收编在 music controller
  // （useMusicPlayer.pauseForTts）里。
  pauseOthers('tts')
  tts.play()
}

const router = useRouter()
function jumpToReader() {
  const r = tts.context.value?.getReaderRoute?.()
  if (!r) return
  router.push({ path: '/novel/reader', query: { site: r.site, bookId: r.bookId, chapterId: r.chapterId } })
}
</script>

<template>
  <div class="footer-player -no-drag">
    <div class="fp-left" @click="jumpToReader" title="回到阅读页">
      <div class="fp-cover">
        <n-icon size="20" :component="HeadsetOutline" style="color: var(--text-muted)" />
      </div>
      <div class="fp-meta">
        <div class="fp-title">{{ ttsMeta?.bookTitle || '听书' }}</div>
        <div class="fp-sub">{{ ttsMeta?.chapterTitle || '正在朗读' }}</div>
      </div>
    </div>

    <div class="fp-center">
      <n-button quaternary circle size="small" @click="tts.stop()" title="停止听书">
        <template #icon><n-icon size="16"><StopOutline /></n-icon></template>
      </n-button>
      <button class="ctrl-play" @click="toggleTtsPlay" :disabled="ttsTotal === 0" :title="ttsPlaying ? '暂停' : '播放'">
        <MorphIcon
          :icon="ttsPlaying ? PAUSE_ICON_D : PLAY_ICON_D"
          :size="18"
          color="#fff"
          :stroke-width="2"
          spring="snappy"
          reduced-motion="user"
        />
      </button>
    </div>

    <div class="fp-progress fp-progress--tts">
      <span class="fp-time tts-count">{{ ttsParagraph >= 0 ? ttsParagraph + 1 : 0 }}</span>
      <div class="tts-track" title="朗读进度">
        <div class="tts-track-fill" :style="{ width: ttsProgressPercent + '%' }" />
      </div>
      <span class="fp-time tts-count">{{ ttsTotal }}</span>
    </div>

    <div class="fp-right fp-right--tts">
      <n-button quaternary circle size="small" @click="tts.close()" title="关闭听书">
        <template #icon><n-icon size="16"><CloseOutline /></n-icon></template>
      </n-button>
      <button class="tts-rate" title="切换语速" @click="cycleRate">
        <span class="tts-rate-label">语速</span>
        <b>{{ rateText }}</b>
      </button>
      <n-select
        v-model:value="ttsEngineModel"
        :options="TTS_ENGINES"
        size="small"
        class="tts-engine"
        :title="ttsEngineModel === 'edge' ? '在线语音（Edge TTS）' : '本地语音（Web Speech）'"
      />
      <n-select
        v-if="voiceOptions.length > 1"
        v-model:value="ttsVoiceModel"
        :options="voiceOptions"
        size="small"
        class="tts-voice"
      />
      <n-popover v-if="ttsEngineModel === 'edge'" trigger="click" placement="top" :show-arrow="false">
        <template #trigger>
          <button class="tts-rate" :class="{ 'tts-rate--active': novelSettingStore.ttsMultiVoice }" title="分声听书：对话按男/女/童音色朗读">
            <span class="tts-rate-label">分声</span>
            <b>{{ novelSettingStore.ttsMultiVoice ? '开' : '关' }}</b>
          </button>
        </template>
        <div class="tts-multi-pop">
          <div class="tts-multi-row">
            <span>分声听书（多角色音色）</span>
            <n-switch v-model:value="ttsMultiVoiceModel" size="small" />
          </div>
          <template v-if="novelSettingStore.ttsMultiVoice">
            <div class="tts-multi-row">
              <span>男角色</span>
              <n-select v-model:value="ttsMaleVoiceModel" :options="voiceOptions" size="tiny" class="tts-multi-select" />
            </div>
            <div class="tts-multi-row">
              <span>女角色</span>
              <n-select v-model:value="ttsFemaleVoiceModel" :options="voiceOptions" size="tiny" class="tts-multi-select" />
            </div>
            <div class="tts-multi-row">
              <span>孩童</span>
              <n-select v-model:value="ttsChildVoiceModel" :options="voiceOptions" size="tiny" class="tts-multi-select" />
            </div>
            <div class="tts-multi-section">角色指定（识别错时点名纠正，优先于自动学习）</div>
            <div v-for="(kind, name) in (novelSettingStore.ttsSpeakerOverrides ?? {})" :key="name" class="tts-multi-row">
              <span class="tts-multi-name" :title="String(name)">{{ name }}</span>
              <n-select
                size="tiny"
                class="tts-multi-kind"
                :options="SPEAKER_KIND_OPTIONS"
                :value="kind"
                @update:value="(v: SpeakerKind) => tts.setSpeakerOverride(String(name), v)"
              />
              <n-button quaternary size="tiny" :title="'移除指定'" @click="tts.setSpeakerOverride(String(name), null)">
                ✕
              </n-button>
            </div>
            <div class="tts-multi-row">
              <n-input v-model:value="newOverrideName" size="tiny" placeholder="角色名，如：纳兰嫣然" @keyup.enter="addSpeakerOverride" />
              <n-button size="tiny" @click="addSpeakerOverride">
                指定
              </n-button>
            </div>
          </template>
          <p class="tts-multi-hint">旁白使用主语音；引号内对话按说话人自动分声，仅在线语音可用</p>
        </div>
      </n-popover>
    </div>
  </div>
</template>

<style scoped>
/* ── 与 FooterPlayer 共用的底栏布局样式（拆分副本，改动需两处同步）── */
.footer-player {
  display: flex;
  align-items: center;
  height: 64px;
  padding: 0 16px;
  gap: 12px;
}
.fp-left { display: flex; align-items: center; gap: 12px; width: 200px; cursor: pointer; flex-shrink: 0; }
.fp-cover { width: 42px; height: 42px; border-radius: var(--radius-sm); background: var(--bg-elevated); overflow: hidden; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.fp-meta { min-width: 0; }
.fp-title { font-size: 12px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fp-sub { font-size: 10px; color: var(--text-muted); margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.fp-center { flex: 1; display: flex; align-items: center; justify-content: center; gap: 8px; }
.ctrl-play {
  width: 38px; height: 38px; border-radius: 50%; border: none;
  background: var(--accent); color: #fff; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 22%, transparent),
    0 2px 8px color-mix(in oklab, var(--accent) 22%, transparent);
  transition: transform 0.15s;
}
.ctrl-play:hover { transform: scale(1.08); }
.ctrl-play:disabled { opacity: 0.4; cursor: not-allowed; }

.fp-progress { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.fp-time { font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; min-width: 38px; }

.fp-right { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }

/* ── 听书模式（原 FooterPlayer 样式随迁）── */
.fp-progress--tts { flex: 1; min-width: 120px; max-width: 340px; justify-content: center; }
.tts-track { flex: 1; min-width: 60px; height: 4px; border-radius: 999px; background: var(--bg-hover); overflow: hidden; }
.tts-track-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 25%, transparent);
  transition: width 0.25s ease;
}
.tts-count { min-width: 26px; text-align: center; }
.fp-right--tts { gap: 8px; }
.tts-rate {
  display: flex; align-items: center; gap: 5px;
  height: 28px; padding: 0 10px;
  border-radius: 999px; border: 1px solid var(--border);
  background: var(--bg-hover); color: var(--text-secondary);
  font-size: 12px; cursor: pointer; transition: all 0.15s ease;
}
.tts-rate:hover { color: var(--text-primary); border-color: var(--border-hover); background: var(--bg-elevated); }
.tts-rate--active { color: var(--accent); border-color: var(--accent); }
.tts-rate--active .tts-rate-label { color: var(--accent); }
.tts-rate-label { font-size: 11px; color: var(--text-muted); }
.tts-rate b { font-weight: 600; font-variant-numeric: tabular-nums; }
.tts-engine { width: 84px; }
.tts-voice { width: 150px; }

/* 分声听书弹层 */
.tts-multi-pop { display: flex; flex-direction: column; gap: 8px; min-width: 240px; }
.tts-multi-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 13px; }
.tts-multi-select { width: 150px; }
.tts-multi-kind { width: 64px; flex-shrink: 0; }
.tts-multi-name { min-width: 0; max-width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tts-multi-section { font-size: 11px; color: var(--text-muted); border-top: 1px solid var(--border); padding-top: 8px; }
.tts-multi-hint { margin: 0; font-size: 11px; color: var(--text-muted); max-width: 240px; }
</style>
