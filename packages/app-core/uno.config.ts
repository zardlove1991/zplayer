/**
 * @zplayer/app-core —— 共享 UnoCSS 配置（desktop / tv 共用）
 *
 * 设计决策：
 * - shortcut 通过 bg-[var(--bg-surface)] 引用 CSS 变量，而非 dark: 前缀
 *   （项目已有 html[data-theme="light"] 变量覆盖机制，CSS 变量天然适配深浅色）
 * - 平台差异（字体/壁纸/zoom）保留在各端 style.css，不在此处定义
 */
import { defineConfig, presetWind, presetIcons, transformerDirectives, transformerVariantGroup } from 'unocss'

export default defineConfig({
  theme: {
    fontSize: {
      micro: ['0.625rem', '0.875rem'],   // 10px
      mini: ['0.6875rem', '1rem'],        // 11px
      compact: ['0.8125rem', '1.125rem'], // 13px
    },
  },
  shortcuts: [
    // === Surface ===
    {
      'bg-surface': 'bg-[var(--bg-surface)]',
      'bg-elevated': 'bg-[var(--bg-elevated)]',
      'bg-hover': 'bg-[var(--bg-hover)]',
    },

    // === Text color ===
    {
      'color-base': 'text-[var(--text-primary)]',
      'color-secondary': 'text-[var(--text-secondary)]',
      'color-muted': 'text-[var(--text-muted)]',
      'color-accent': 'text-[var(--accent)]',
    },

    // === Border ===
    {
      'border-base': 'border border-[var(--border)]',
      'border-hover': 'border border-[var(--border-hover)]',
    },

    // === Action buttons ===
    {
      'btn-action': 'inline-flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border)] px-3 py-1.5 opacity-75 hover:opacity-100 hover:bg-[var(--bg-hover)] disabled:pointer-events-none disabled:opacity-30',
      'btn-action-icon': 'inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-md)] border border-[var(--border)] opacity-75 hover:opacity-100 hover:bg-[var(--bg-hover)] disabled:pointer-events-none disabled:opacity-30',
    },

    // === Surface cards ===
    {
      'surface-card': 'rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--bg-surface)]',
      'surface-elevated': 'rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--bg-elevated)]',
    },

    // === Utility ===
    {
      'op-fade': 'opacity-65',
      'op-mute': 'opacity-30',
    },

    // === Z-index layers ===
    {
      'z-top-nav': 'z-60',
      'z-panel-content': 'z-70',
      'z-drawer-content': 'z-100',
    },
  ],
  presets: [
    presetWind(),
    presetIcons({ scale: 1.2 }),
  ],
  transformers: [
    transformerDirectives(),
    transformerVariantGroup(),
  ],
})
