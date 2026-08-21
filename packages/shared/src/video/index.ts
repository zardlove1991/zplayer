// packages/shared/src/video/index.ts
// video 模块 barrel: 10 adapter + 5 store + 2 composable。mobile/desktop 共享视频业务。
// 顶层 @zplayer/shared 只导 core, video 走子路径 @zplayer/shared/video（避免全量引入）。
export * from './adapters/factory'
export * from './adapters/types'
export * from './stores/site'
export * from './stores/history'
export * from './stores/favorite'
export * from './stores/player'
export * from './stores/setting'
export * from './playback-skip'
export * from './composables/useFilm'
export * from './composables/useSource'
export * from './composables/useTmdbEnrich'
export * from './tmdb'
export * from './douban'
export * from './hot'
export * from './association'
export * from './local-tvbox'
