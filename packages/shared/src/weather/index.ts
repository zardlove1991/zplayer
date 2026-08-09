// packages/shared/src/weather/index.ts
// weather shared barrel：类型 + 适配器 + store + composable + 内置城市列表。
// 供 mobile（pages-sub/weather）使用；desktop 后续可直接复用。
export * from './types'
export * from './adapters/factory'
export * from './stores/weather'
export * from './composables/useWeather'
export * from './composables/locate'
export * from './data/city-list'
