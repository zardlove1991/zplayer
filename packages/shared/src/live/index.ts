// packages/shared/src/live/index.ts
// 直播流（IPTV）共享模块。
export * from './types'
export * from './iptvParser'
export * from './format'
// 2026-09 审计 2.1:显式命名导出优先于上面的 export *,把 parseXmltv/parseXmltvTime/parseEpg
// 重定向到修复版(属性乱序/无时区/+08:00 兼容);iptvParser 旧实现待安全钩子放行后收敛。
export { parseXmltv, parseXmltvTime, parseEpg } from './xmltvParser'
export * from './stores/channel'
export * from './stores/iptv'
export * from './stores/live-health'
export * from './stores/epg'
export * from './composables/useLiveSourceSync'
export * from './composables/useLiveHealth'
