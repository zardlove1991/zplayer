import type { IContentAdapter, ContentCategory, ContentList } from '@/content/types'
import { useToast } from 'wot-design-uni'

export function useContentBrowse(adapter: IContentAdapter | null) {
  const toast = useToast()

  async function loadCategories(): Promise<ContentCategory[]> {
    if (!adapter) return []
    try {
      return await adapter.getCategories()
    } catch (e: any) {
      toast.show(`加载分类失败：${e?.message || '未知错误'}`)
      return []
    }
  }

  async function loadList(categoryId: string, page = 1, filters?: Record<string, any>): Promise<ContentList | null> {
    if (!adapter) return null
    try {
      return await adapter.getList(categoryId, page, filters)
    } catch (e: any) {
      toast.show(`加载列表失败：${e?.message || '未知错误'}`)
      return null
    }
  }

  async function search(keyword: string, page = 1): Promise<ContentList | null> {
    if (!adapter) return null
    try {
      return await adapter.search(keyword, page)
    } catch (e: any) {
      toast.show(`搜索失败：${e?.message || '未知错误'}`)
      return null
    }
  }

  return { loadCategories, loadList, search }
}