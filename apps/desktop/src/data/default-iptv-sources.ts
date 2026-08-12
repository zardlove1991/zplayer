// apps/desktop/src/data/default-iptv-sources.ts
// 内置默认直播源：单一数据源统一收口到 @zplayer/shared/live，
// 与 mobile / aggregate-plugin（sources.live）共用同一份清单，避免各端重复定义漂移。
export { DEFAULT_IPTV_SOURCES } from '@zplayer/shared/live'