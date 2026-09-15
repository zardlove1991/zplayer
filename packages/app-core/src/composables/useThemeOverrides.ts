import { computed } from 'vue'
import { useSettingStore, themeColorOptions } from '@zplayer/shared/video'
import type { GlobalThemeOverrides } from 'naive-ui'

/**
 * 共享 naive-ui 主题覆盖（desktop / tv 共用）。
 * 把 setting store 的主题色注入 common.primaryColor* + Button/Input/Card/Tabs/Switch/Tag/Spin/Empty 等。
 *
 * desktop 需要追加 primaryColorSuppl（深色下 Slider/Switch/Dropdown/Menu/GradientText 的
 * 主题色派生自 primaryColorSuppl，naive commonDark 硬编码为 rgb(42,148,125)，
 * 不覆盖的话进度条/开关永远不跟主题色）。其它端不依赖这个值。
 *
 * 调用方: App.vue 的 <n-config-provider :theme-overrides="themeOverrides"> 即可。
 */
/**
 * extraOverrides 用 getter 函数返回（响应式合并），典型用法：
 *   useThemeOverrides(() => ({ common: { primaryColorSuppl: hex } }))
 */
export function useThemeOverrides(
  extraOverrides?: () => GlobalThemeOverrides | undefined,
) {
  const settingStore = useSettingStore()

  const primaryHex = computed(() =>
    themeColorOptions.find(c => c.value === settingStore.themeColorValue)?.primary || '#10b981',
  )

  const themeOverrides = computed<GlobalThemeOverrides>(() => {
    const hex = primaryHex.value
    // 主题色对应的前景文字色：浅主题色（amber/green/orange/pink/red/teal）
    // 配深字才有可读性；深主题色（blue/purple）配白字勉强达标。
    // 写死白字会让 amber/orange 等浅色按钮变成「白字浅色底」基本看不见。
    const currentOption = themeColorOptions.find(c => c.value === settingStore.themeColorValue)
    const onPrimary = currentOption?.onPrimary ?? '#fff'
    const base: GlobalThemeOverrides = {
      common: {
        primaryColor: hex,
        primaryColorHover: hex,
        primaryColorPressed: hex,
        borderRadius: '10px',
        borderRadiusSmall: '6px',
      },
      Button: {
        textColorPrimary: onPrimary,
        colorPrimary: hex,
        colorHoverPrimary: hex,
        colorPressedPrimary: hex,
        textColor: 'var(--text-primary)',
        color: 'var(--bg-elevated)',
        colorHover: 'var(--bg-hover)',
        colorPressed: 'var(--bg-hover)',
        borderColor: 'var(--border)',
        borderColorHover: 'var(--border-hover)',
        borderRadiusMedium: '10px',
        borderRadiusSmall: '6px',
        fontWeight: '500',
      },
      Input: {
        borderRadius: '10px',
        color: 'var(--bg-elevated)',
        colorFocus: 'var(--bg-elevated)',
        borderColor: 'var(--border)',
        borderColorHover: 'var(--border-hover)',
        borderColorFocus: hex,
        textColor: 'var(--text-primary)',
      },
      Card: {
        borderRadius: '10px',
        color: 'var(--bg-surface)',
        borderColor: 'var(--border)',
        textColor: 'var(--text-primary)',
      },
      Tag: { borderRadius: '999px' },
      Tabs: { tabTextColorActive: hex, tabTextColorHover: hex, barColor: hex },
      Switch: { railColorActive: hex },
      Empty: { textColor: 'var(--text-muted)' },
      Spin: { textColor: 'var(--text-secondary)' },
    }
    const extra = extraOverrides?.()
    if (extra) {
      return mergeOverrides(base, extra)
    }
    return base
  })

  return { themeOverrides, primaryHex }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function mergeOverrides(base: GlobalThemeOverrides, extra: GlobalThemeOverrides): GlobalThemeOverrides {
  // 仅做浅合并（base 是组件键，extra 通常只动 common.primaryColorSuppl 一个字段）。
  // GlobalThemeOverrides 是开放索引签名（common + 任意组件键），TS 无法精确 narrow，
  // 用 Record<string, unknown> 做中转 + 最后一道 cast 收回，保持原 any 链只在边界出现。
  const out: Record<string, unknown> = { ...base }
  const extraKeys = Object.keys(extra) as Array<keyof GlobalThemeOverrides>
  for (const k of extraKeys) {
    const a = out[k]
    const b = extra[k]
    if (isPlainObject(a) && isPlainObject(b)) out[k] = { ...a, ...b }
    else out[k] = b ?? a
  }
  return out as GlobalThemeOverrides
}