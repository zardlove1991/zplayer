// packages/shared/src/weather/index.ts
// weather shared barrel：类型 + 适配器 + store + composable + 内置城市列表。
// 当前由 desktop 使用；mobile 侧页面已移除，配置改由桌面端扫码导入。
export * from './types'
export * from './adapters/factory'
export * from './stores/weather'
export * from './composables/useWeather'
export * from './composables/locate'
export * from './data/city-list'
