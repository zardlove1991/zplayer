import { createSourceHealthStore } from '../../core/source-health'
import type { NovelSourceHealth } from '../types/novel-health'

export type { NovelHealthStatus, NovelSourceHealth, NovelCapabilityStatus } from '../types/novel-health'

/** 小说书源健康 store（C13 收编：骨架在 core/source-health，store id 保持原值零迁移） */
export const useNovelSourceHealthStore = createSourceHealthStore<NovelSourceHealth>('novel-source-health', {
  recordKey: record => record.siteId,
})
