import { createSourceHealthStore } from '@zplayer/shared/core'
import type { SiteHealth } from '@zplayer/shared/video'

export type { CapabilityStatus, HealthStatus, SiteHealth } from '@zplayer/shared/video'

/** 视频源健康 store（C13 补齐：骨架在 @zplayer/shared/core，mobile 同 id 不同端无冲突） */
export const useSiteHealthStore = createSourceHealthStore<SiteHealth>('site-health', {
  recordKey: record => record.siteId,
})
