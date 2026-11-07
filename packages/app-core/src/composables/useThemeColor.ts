import { watch } from 'vue'
import { useSettingStore, themeColorOptions } from '@zplayer/shared/video'
import { withViewTransition } from './useViewTransition'

/**
 * 主题色 → CSS 变量注入。
 * 把 setting store 的主题色预设（hex）注入 :root，
 * hover/pressed/glow/bg 用 color-mix 从所选颜色派生，保证与主题色一致。
 * 切换走 View Transitions API 做圆形色彩扩散，跟明暗切换用同一套体验。
 */
export function useThemeColor() {
  const settingStore = useSettingStore()

  function apply(value: string) {
    const opt = themeColorOptions.find(c => c.value === value)
    const hex = opt?.primary || '#10b981'
    // 浅主题色（amber/green/orange/pink/red/teal）配深字才能看清；
    // 写死白字会让这些主题色的 .btn-primary / .brand-mark / --accent 实色块全部变成「白字浅底」。
    const onPrimary = opt?.onPrimary || '#fff'
    const secondary = opt?.secondary || hex
    withViewTransition(() => {
      const root = document.documentElement
      root.style.setProperty('--accent', hex)
      root.style.setProperty('--accent-secondary', secondary)
      root.style.setProperty('--accent-gradient', `linear-gradient(90deg, ${hex}, ${secondary})`)
      root.style.setProperty('--on-primary', onPrimary)
      root.style.setProperty('--accent-hover', 'color-mix(in oklab, ' + hex + ' 92%, white)')
      root.style.setProperty('--accent-pressed', 'color-mix(in oklab, ' + hex + ' 88%, black)')
      root.style.setProperty('--accent-glow', 'color-mix(in oklab, ' + hex + ' 35%, transparent)')
      root.style.setProperty('--accent-bg', 'color-mix(in oklab, ' + hex + ' 12%, transparent)')
    })
  }

  apply(settingStore.themeColorValue)
  watch(() => settingStore.themeColorValue, apply)
}
