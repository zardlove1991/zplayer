/**
 * Comic reader settings store — 阅读器显示偏好 + 当前漫画源。
 *
 * 沿用 novel-setting 模式：
 *   - 扁平 ref 状态
 *   - persist: true
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { DEFAULT_COMIC_SITE } from '../adapters/factory'

export type ComicReaderBackground = 'dark' | 'light'
export type ComicReadingMode = 'vertical' | 'horizontal'

/** 漫画库页内 tab（推荐/分类/排行；聚合浏览页的模式记忆） */
export type ComicBrowseTab = 'home' | 'category' | 'ranking'

export const COMIC_READER_BACKGROUNDS: Array<{ value: ComicReaderBackground, label: string }> = [
  { value: 'dark', label: '夜间' },
  { value: 'light', label: '日间' },
]

export const COMIC_READING_MODES: Array<{ value: ComicReadingMode, label: string }> = [
  { value: 'vertical', label: '上下滚动' },
  { value: 'horizontal', label: '左右翻页' },
]

export const useComicSettingStore = defineStore('comic-setting', () => {
  // 默认夜间：与 app 深色基调一致
  const readerBackground = ref<ComicReaderBackground>('dark')
  const readingMode = ref<ComicReadingMode>('vertical')
  // 搜索页默认关键词
  const lastSearchKeyword = ref('')
  // 当前漫画源（同族镜像间切换，首页/搜索/排行共用）
  const currentSite = ref(DEFAULT_COMIC_SITE)
  // 漫画库页内 tab 记忆（推荐/分类/排行；设备本地偏好，不进云同步域）
  const currentTab = ref<ComicBrowseTab>('home')

  const currentReaderBackgroundLabel = computed(
    () => COMIC_READER_BACKGROUNDS.find(b => b.value === readerBackground.value)?.label || '夜间',
  )

  return {
    readerBackground,
    readingMode,
    lastSearchKeyword,
    currentSite,
    currentTab,
    currentReaderBackgroundLabel,
  }
}, {
  persist: true,
})
