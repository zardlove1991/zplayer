import { computed, ref } from 'vue'
import { darkTheme, lightTheme, type GlobalTheme } from 'naive-ui'
import { useSettingStore } from '@zplayer/shared/video'
import { withViewTransition } from './useViewTransition'

/**
 * 系统深色偏好（模块级单例）：监听 matchMedia('(prefers-color-scheme: dark)')。
 * 供 App.vue 切换 naive-ui 主题 + <html data-theme>，供 Settings 展示当前模式。
 */
const systemDark = ref(false)
let systemBound = false

function readSystemDark(): boolean {
  try {
    if (typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      if (mq && typeof mq.matches === 'boolean') return mq.matches
    }
  } catch {
    // 忽略
  }
  return false
}

function bindSystemTheme() {
  if (systemBound) return
  systemBound = true
  systemDark.value = readSystemDark()
  if (typeof window !== 'undefined' && window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = (e: MediaQueryListEvent) => {
      systemDark.value = e.matches
    }
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', handler)
    else if (typeof mq.addListener === 'function') (mq as any).addListener(handler)
  }
}

export function useThemeMode() {
  const settingStore = useSettingStore()
  bindSystemTheme()

  /** 实际是否深色：system 时跟随系统 */
  const isDark = computed(() => {
    if (settingStore.themeMode === 'system') return systemDark.value
    return settingStore.themeMode === 'dark'
  })

  const currentTheme = computed<GlobalTheme>(() => (isDark.value ? darkTheme : lightTheme))

  function setDataTheme(dark: boolean) {
    if (typeof document === 'undefined') return
    withViewTransition(() => {
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
    })
  }

  return { isDark, currentTheme, setDataTheme }
}
