import { createSiteHealthChecker } from '@zplayer/shared/video'
import { useSiteHealthStore } from '@/stores/site-health'

/**
 * 视频源健康检测（C13 收编：probe/buildRecord/骨架唯一实现在 shared/video
 * source-health，本文件只剩端侧 store 绑定；runCheck 供编辑弹窗表单预览）。
 */
const checker = createSiteHealthChecker(() => useSiteHealthStore())

export function useSiteHealth() {
  return {
    runCheck: checker.runCheck,
    checkOne: checker.checkOne,
    checkAllInBackground: checker.checkAllInBackground,
  }
}
