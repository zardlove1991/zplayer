import { createSourceHealthStore } from '@zplayer/shared/core'
import type { SiteHealth } from '@zplayer/shared/video'

export type { CapabilityStatus, HealthStatus, SiteHealth } from '@zplayer/shared/video'

/** TV 视频源健康 store（C13 收编：骨架在 @zplayer/shared/core，store id 保持原值零迁移） */
export const useSiteHealthStore = createSourceHealthStore<SiteHealth>('tv-site-health', {
  recordKey: record => record.siteId,
})
