// packages/shared/src/global.d.ts
// 触发 pinia-plugin-persistedstate 的 module augmentation（让 persist 选项成为 DefineSetupStoreOptions 合法属性）。
// stores 用 persist 选项，但 tsc 不自动加载未 import 的 augmentation，需 side-effect import 触发。
import 'pinia-plugin-persistedstate'

// 构建时常量（vite define），shared tsc 编译时识别类型，运行时值由各端 vite define 注入：
// - 两端默认空壳：VITE_DEFAULT_SOURCES=true 时才内置默认视频源（见各自 vite.config）
// 因 import 让本文件变 module，用 declare global 保持 __INCLUDE_DEFAULT_SOURCES__ 全局可见。
declare global {
  const __INCLUDE_DEFAULT_SOURCES__: boolean
}

export {}
