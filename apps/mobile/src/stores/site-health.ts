import { createSourceHealthStore } from '@zplayer/shared/core'
import type { SiteHealth } from '@/types/site-health'

export type { HealthStatus, SiteHealth } from '@/types/site-health'

/** 视频源健康 store（C13 收编：骨架在 @zplayer/shared/core，store id 保持原值零迁移） */
export const useSiteHealthStore = createSourceHealthStore<SiteHealth>('site-health', {
  recordKey: record => record.siteId,
})
