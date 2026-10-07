import { createSiteHealthChecker } from '@zplayer/shared/video'
import { useSiteHealthStore } from '@/stores/site-health'

/**
 * 视频源健康检测（C13 收编：probe/buildRecord/骨架唯一实现在 shared/video
 * source-health，本文件只剩端侧 store 绑定）。
 * checkOneInline = 工厂 runCheck 的别名：编辑页纯检测不写 store（源可能没保存）。
 */
const checker = createSiteHealthChecker(() => useSiteHealthStore())

export function useSiteHealth() {
  return {
    checkOne: checker.checkOne,
    checkAllInBackground: checker.checkAllInBackground,
    checkOneInline: checker.runCheck,
  }
}
