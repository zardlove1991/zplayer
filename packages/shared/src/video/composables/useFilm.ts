import { useSource } from './useSource'

export function useFilm() {
  const { currentAdapter } = useSource()

  async function getCategories() {
    if (!currentAdapter.value) return []
    return currentAdapter.value.getCategories()
  }

  async function getVideoList(tid: string, page: number, filters?: Record<string, any>) {
    if (!currentAdapter.value) return null
    return currentAdapter.value.getVideoList(tid, page, filters)
  }

  async function getVideoDetail(id: string) {
    if (!currentAdapter.value) return null
    return currentAdapter.value.getVideoDetail(id)
  }

  async function search(keyword: string, page: number) {
    if (!currentAdapter.value) return null
    return currentAdapter.value.search(keyword, page)
  }

  async function getPlayUrl(playFlag: string, playUrl: string) {
    if (!currentAdapter.value) return []
    return currentAdapter.value.getPlayUrl(playFlag, playUrl)
  }

  return {
    getCategories,
    getVideoList,
    getVideoDetail,
    search,
    getPlayUrl,
  }
}
