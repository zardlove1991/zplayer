/**
 * Novel reader settings store — reader display preferences.
 *
 * Follows the same pattern as stores/player.ts:
 *   - Flat ref state for each setting
 *   - persist: true
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { SpeakerKind } from '../tts/types'
import type { ChineseCharSet } from '../utils/chinese-convert'

export type { ChineseCharSet } from '../utils/chinese-convert'
export type { SpeakerKind } from '../tts/types'
export type ReaderTheme = 'light' | 'sepia' | 'dark' | 'green'
export type TurnPageType = 'cover' | 'transition' | 'none'
export type NovelTtsEngineName = 'web-speech' | 'edge'

export const READER_THEMES: Array<{ value: ReaderTheme, label: string }> = [
  { value: 'light', label: '默认' },
  { value: 'sepia', label: '纸张' },
  { value: 'dark', label: '夜间' },
  { value: 'green', label: '护眼' },
]

export const FONT_SIZE_OPTIONS = [14, 16, 18, 20, 22, 24, 28, 32]
export const LINE_HEIGHT_OPTIONS = [1.5, 1.6, 1.8, 2.0, 2.2, 2.4]

/** 阅读字符集选项：简体 / 繁体 */
export const CHAR_SET_OPTIONS: Array<{ value: ChineseCharSet, label: string }> = [
  { value: 'simp', label: '简体' },
  { value: 'trad', label: '繁体' },
]

export const useNovelSettingStore = defineStore('novel-setting', () => {
  // Reader display
  const fontSize = ref(18)
  const lineHeight = ref(1.8)
  // 默认夜间模式：与 app 深色基调一致（#0c0e12），阅读时不与整体风格割裂
  const readerTheme = ref<ReaderTheme>('dark')
  const turnPageType = ref<TurnPageType>('cover')
  // 阅读字符集：simp 简体 / trad 繁体（渲染正文时实时转换）
  const charSet = ref<ChineseCharSet>('simp')

  // Behavior
  const autoLoadNext = ref(true)

  // 听书（TTS）：语速 + 语音（id 为引擎语音 id，Web Speech 用 voice.name）
  const ttsRate = ref(1)
  const ttsVoiceId = ref('')
  const ttsEngine = ref<NovelTtsEngineName>('edge')

  // 分声听书（多角色音色，仅 Edge 引擎生效）：旁白恒用 ttsVoiceId，对话按男/女/童分声。
  // 默认开启（这就是听书功能的预期形态）；不想要单声的关掉即可
  const ttsMultiVoice = ref(true)
  const ttsVoiceMale = ref('zh-CN-YunxiNeural')
  const ttsVoiceFemale = ref('zh-CN-XiaoyiNeural')
  const ttsVoiceChild = ref('zh-CN-XiaoyouNeural')
  /** 角色名 → 档位手动映射（子串匹配优先于词表推断；UI 后续开放） */
  const ttsSpeakerOverrides = ref<Record<string, SpeakerKind>>({})

  // Search defaults
  const lastSearchKeyword = ref('')

  const currentFontSizeLabel = computed(() => `${fontSize.value}px`)
  const currentLineHeightLabel = computed(() => `${lineHeight.value.toFixed(1)}`)
  const currentThemeLabel = computed(() => READER_THEMES.find(t => t.value === readerTheme.value)?.label || '默认')
  const currentCharSetLabel = computed(() => CHAR_SET_OPTIONS.find(o => o.value === charSet.value)?.label || '简体')

  return {
    fontSize,
    lineHeight,
    readerTheme,
    turnPageType,
    charSet,
    autoLoadNext,
    ttsRate,
    ttsVoiceId,
    ttsEngine,
    ttsMultiVoice,
    ttsVoiceMale,
    ttsVoiceFemale,
    ttsVoiceChild,
    ttsSpeakerOverrides,
    lastSearchKeyword,
    currentFontSizeLabel,
    currentLineHeightLabel,
    currentThemeLabel,
    currentCharSetLabel,
  }
}, {
  persist: true,
})
