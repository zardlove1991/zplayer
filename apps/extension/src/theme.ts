// Naive UI 主题配置（popup / options 共用）：暗色基底 + 调谐台色彩令牌，
// 与 overlay/浮条的手写样式同一套色值——页面层用组件库，注入层保持自治。
import { darkTheme } from 'naive-ui'
import type { GlobalThemeOverrides } from 'naive-ui'

export const naiveTheme = darkTheme

export const naiveThemeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#56d4ff',
    primaryColorHover: '#7adfff',
    primaryColorPressed: '#0e7ec2',
    primaryColorSuppl: '#0e7ec2',
    bodyColor: '#070b10',
    cardColor: '#0d141d',
    modalColor: '#0d141d',
    popoverColor: '#111a24',
    inputColor: '#0a1017',
    tableColor: '#0d141d',
    borderColor: '#1b2836',
    dividerColor: '#1b2836',
    textColorBase: '#dde7f0',
    textColor1: '#dde7f0',
    textColor2: '#8fa1b3',
    textColor3: '#6b7f94',
    borderRadius: '4px',
    fontFamily: "system-ui, 'Segoe UI', 'Microsoft YaHei UI', sans-serif",
    fontFamilyMono: "'Cascadia Mono', 'Cascadia Code', Consolas, 'Courier New', monospace",
    errorColor: '#ff6b6b',
    successColor: '#3ddc84',
    warningColor: '#ffb454',
  },
}
