import { createSourceHealthStore } from '../../core/source-health'
import type { LiveHealth } from '../types'

/** 直播源健康 store（C13 收编：骨架在 core/source-health，store id 保持原值零迁移） */
export const useLiveHealthStore = createSourceHealthStore<LiveHealth>('live-health', {
  recordKey: record => record.sourceId,
})
