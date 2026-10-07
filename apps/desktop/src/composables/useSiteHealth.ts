import type { Site } from '@zplayer/shared/video'
import { createSiteHealthChecker } from '@zplayer/shared/video'
import { useSiteHealthStore } from '@/stores/site-health'

/**
 * 视频源健康检测（C13 补齐：probe/骨架唯一实现在 shared/video，本文件是桌面端
 * store 绑定）。checkOneInline = 工厂 runCheck：编辑弹窗纯检测不写 store。
 */
const checker = createSiteHealthChecker(() => useSiteHealthStore())

export function useSiteHealth() {
  return {
    runCheck: checker.runCheck,
    checkOne: checker.checkOne,
    checkAllInBackground: checker.checkAllInBackground,
    checkOneInline: checker.runCheck,
  }
}
