// @zplayer/app-core —— 平台无关的 UI 业务层（desktop / tv 共用）
// 约定：
// - 包内禁止使用 '@/' 别名（vite alias 是全局的，会误解析到 apps/*/src）
// - 对外一律走子路径 exports（与 packages/shared 一致，保证 tree-shaking）
// - 不放 Electron / Capacitor 相关代码；平台能力通过注入（CapabilityBridge / AppPlatformConfig）获得

// 注：createUniGlobal 与 uni-shim/ui 仍留在各端，未下沉。
// 原因：createUniGlobal 要把「端内 ui shim」与「共享 nav/storage」组装成 window.uni，
// 而 ui.ts 两端存在真实行为差异——TV 的 showModal 返回 window.confirm（遥控器 Esc=取消），
// desktop 恒 resolve(true)。这不是可忽略的漂移，统一前需单独决策（见方案 §1.3 与期 1）。

// 注意：不走 barrel 导出 .vue —— 纯 tsc 无法解析 .vue（需 vue-tsc），
// 且两端一律从子路径导入（@zplayer/app-core/components/SearchInput.vue）。
export { useAudioEngine, type AudioEngineCallbacks } from './composables/useAudioEngine'
export { useThemeColor } from './composables/useThemeColor'
export { useThemeMode } from './composables/useThemeMode'
export { useThemeOverrides } from './composables/useThemeOverrides'
// themeColorOptions 的真相源在 @zplayer/shared/video，此处不再转发。
