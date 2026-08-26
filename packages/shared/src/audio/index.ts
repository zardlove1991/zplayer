/**
 * audio shared barrel —— 11 个 export + factory + 3 store + 1 composable + 类型。
 * adapter class 不直接 export，调用方用 getAudioAdapter(kind) / getItunesDiscovery()。
 */

export * from './types'

export * from './adapters/factory'

export * from './stores/audio-subscription'
export * from './stores/audio-history'
export * from './stores/audio-setting'
export * from './stores/audio-search-history'

export * from './composables/useAudio'
