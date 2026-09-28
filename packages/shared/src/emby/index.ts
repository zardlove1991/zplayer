// packages/shared/src/emby/index.ts
export * from './types'
export {
  authenticateByName,
  embyImageUrl,
  embyStreamUrl,
  fetchEpisodes,
  fetchItemById,
  fetchItems,
  fetchPlaybackInfo,
  fetchSeasons,
  fetchViews,
  normalizeEmbyBase,
} from './client'
export { getEmbyDeviceId, useEmbyStore } from './stores/emby'
export { useEmbyServers } from './composables/useEmbyServers'
export {
  beginEmbyPlayback,
  bindEmbyServerResolver,
  embyReportProgress,
  endEmbyPlayback,
  isEmbyPlaybackActive,
} from './progress'
