import { watch } from 'vue'
import { useSettingStore, themeColorOptions } from '@zplayer/shared/video'

/**
 * 主题色 → CSS 变量注入。
 * 把 setting store 的 8 色预设（hex）转成 oklch 注入 :root。
 */
export function useThemeColor() {
  const settingStore = useSettingStore()

  function hexToOklch(hex: string) {
    const r = parseInt(hex.slice(1, 3), 16) / 255
    const g = parseInt(hex.slice(3, 5), 16) / 255
    const b = parseInt(hex.slice(5, 7), 16) / 255
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    const L = Math.min(0.78, Math.max(0.2, lum))
    return {
      base: L,
      hover: Math.min(0.85, L + 0.08),
      pressed: Math.max(0.12, L - 0.08),
    }
  }

  function apply(value: string) {
    const opt = themeColorOptions.find(c => c.value === value)
    const hex = opt?.primary || '#10b981'
    const o = hexToOklch(hex)
    const root = document.documentElement
    root.style.setProperty('--accent', `oklch(${o.base.toFixed(2)} 0.15 155)`)
    root.style.setProperty('--accent-hover', `oklch(${o.hover.toFixed(2)} 0.15 155)`)
    root.style.setProperty('--accent-pressed', `oklch(${o.pressed.toFixed(2)} 0.15 155)`)
    root.style.setProperty('--accent-glow', `oklch(${o.base.toFixed(2)} 0.15 155 / 0.35)`)
    root.style.setProperty('--accent-bg', `oklch(${o.base.toFixed(2)} 0.15 155 / 0.12)`)
  }

  apply(settingStore.themeColorValue)
  watch(() => settingStore.themeColorValue, apply)
}
