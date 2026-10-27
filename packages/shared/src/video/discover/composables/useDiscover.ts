// 发现层页面编排（批次 G）：按 store 偏好分发加载 + loading/error 态。
// 点击条目跳跨源搜索由页面做（发现层只供片名，片源走用户配的源——批次 B 聚合搜索）。
import { ref } from 'vue'
import { DiscoverError, fetchDiscoverBoard, fetchDoubanSubjects } from '../client'
import { useDiscoverStore } from '../store'
import type { DiscoverItem } from '../types'

export function useDiscover() {
  const store = useDiscoverStore()
  const items = ref<DiscoverItem[]>([])
  const loading = ref(false)
  const error = ref('')
  let round = 0

  /**
   * 按 store 偏好加载当前视图。全路径不抛（失败收敛为 error 文案 + 空列表，
   * 页面静默隐藏区块——计划约定：失败降级不做重试风暴）。
   * 换 tab/换源后旧轮晚到结果不落屏（round 代际）。
   */
  async function load(opts: { force?: boolean } = {}): Promise<DiscoverItem[]> {
    const token = ++round
    loading.value = true
    error.value = ''
    try {
      let list: DiscoverItem[]
      if (store.source === 'douban') {
        list = await fetchDoubanSubjects(store.doubanType, store.doubanTag, { force: opts.force })
      }
      else {
        list = await fetchDiscoverBoard(store.boardId, { force: opts.force })
      }
      if (token !== round) return items.value
      items.value = list
      return list
    }
    catch (e) {
      if (token !== round) return items.value
      items.value = []
      error.value = e instanceof DiscoverError ? e.message : '加载失败'
      return []
    }
    finally {
      if (token === round) loading.value = false
    }
  }

  return { items, loading, error, load }
}
