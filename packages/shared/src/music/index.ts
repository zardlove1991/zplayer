// music shared barrel: 11 adapter（factory+lazy 内部注册）+ 6 store + 1 composable(useMusicLyrics) + match 工具。
// useMusic + useMusicBrowse 留 mobile（用 uni，Phase 2a 决策）。
// mobile/desktop 共享音乐业务（不含页面 + uni composable）。
// 各 adapter class 不直接 export，调用方用 getMusicAdapter(source)。

export * from './adapters/factory'
export * from './adapters/types'

export * from './gain'
export * from './volume-controller'
export * from './word-lyrics'

export * from './stores/music'
export * from './stores/netease-device'
export * from './stores/music-favorite'
export * from './stores/music-history'
export * from './stores/music-search-history'
export * from './stores/music-playlist'
export * from './stores/mini-player'

export * from './composables/useMusicLyrics'
export * from './composables/useSearchSuggest'
export * from './match'
export * from './cross-source'
export * from './mv-bilibili'

// 音乐插件引擎（MusicFree 兼容插件运行时）
export * from './pluginEngine'
