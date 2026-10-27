// packages/shared/src/live/index.ts
// 直播流（IPTV）共享模块。
export * from './types'
export * from './iptvParser'
export * from './format'
export * from './catchup'
// 批次 F：频道级分片探活 + 导出 M3U（纯函数/编排器在 channel-probe，UI 编排在 composables）
export * from './channel-probe'
// 2026-09 审计 2.1:显式命名导出优先于上面的 export *,把 parseXmltv/parseXmltvTime/parseEpg
// 重定向到修复版(属性乱序/无时区/+08:00 兼容);iptvParser 旧实现待安全钩子放行后收敛。
// 2026-09-19:+ normalize/频道名索引,tvg-id 与 EPG channelId 对不上时的次级匹配链路。
export { parseXmltv, parseXmltvTime, parseEpg, parseEpgChannelNames, normalizeChannelName, decodeEpgText, type EpgPayload } from './xmltvParser'
export * from './stores/channel'
export * from './stores/iptv'
export * from './stores/live-health'
export * from './stores/epg'
export * from './stores/channel-probe'
export * from './stores/live-favorite'
export * from './composables/useLiveSourceSync'
export * from './composables/useLiveHealth'
export * from './composables/useChannelProbe'
