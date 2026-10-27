import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { DiscoverBoardId, DiscoverDoubanType, DiscoverSource } from './types'

/**
 * 发现层偏好 store（批次 G）。**刻意不进 SYNC_DOMAINS**：推荐源/榜单 tab 是设备本地
 * 的浏览偏好（换设备不丢内容，只丢「上次看到哪个 tab」），同步价值低（domains.ts 登记
 * 注释同 video-quality 先例）。
 */
export const useDiscoverStore = defineStore('video-discover', () => {
  /** 推荐源三选一：hotlist（60s 影视榜）默认。 */
  const source = ref<DiscoverSource>('hotlist')
  /** 用户显式选过推荐源后为 true（touched 标记，LibreTV 同款：用户选择优先于默认）。 */
  const sourceTouched = ref(false)
  /** hotlist 源的当前榜单 tab。 */
  const boardId = ref<DiscoverBoardId>('weekly-movie')
  /** douban 源的 type × tag。 */
  const doubanType = ref<DiscoverDoubanType>('tv')
  const doubanTag = ref('热门')
  /** 首页发现区块开关（不想看的用户可整体关掉）。 */
  const enabled = ref(true)
  /**
   * 配源用户的 rail 默认收起（一行入口，~28px，不占首屏）；点击展开。
   * 未配源空态不受此字段影响（始终展开当首屏内容）。持久化：展开偏好跨会话保留。
   */
  const collapsed = ref(true)

  function setSource(next: DiscoverSource): void {
    source.value = next
    sourceTouched.value = true
  }

  return {
    source,
    sourceTouched,
    boardId,
    doubanType,
    doubanTag,
    enabled,
    collapsed,
    setSource,
  }
}, {
  persist: true,
})
