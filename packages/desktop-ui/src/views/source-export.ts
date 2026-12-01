import type { Site } from '@zplayer/shared/video'

/** 导出源配置：Site[] 序列化为缩进 2 的 JSON（可直接回填「JSON 导入」） */
export function serializeSitesForExport(sites: Site[]): string {
  return JSON.stringify(sites, null, 2)
}