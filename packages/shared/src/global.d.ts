// packages/shared/src/global.d.ts
// 触发 pinia-plugin-persistedstate 的 module augmentation（让 persist 选项成为 DefineSetupStoreOptions 合法属性）。
// stores 用 persist 选项，但 tsc 不自动加载未 import 的 augmentation，需 side-effect import 触发。
import 'pinia-plugin-persistedstate'

export {}
