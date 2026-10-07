import { createSourceHealthStore } from '../../core/source-health'
import type { ComicSourceHealth } from '../types/comic-health'

export type { ComicHealthStatus, ComicSourceHealth, ComicCapabilityStatus } from '../types/comic-health'

/** 漫画源健康 store（C13 收编：骨架在 core/source-health，store id 保持原值零迁移） */
export const useComicSourceHealthStore = createSourceHealthStore<ComicSourceHealth>('comic-source-health', {
  recordKey: record => record.siteId,
})
