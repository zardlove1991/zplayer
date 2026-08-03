import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface FavoriteItem {
  id: string
  name: string
  pic?: string
  type?: string
  siteId: string
  addedAt: number
}

export const useFavoriteStore = defineStore('favorite', () => {
  const favorites = ref<FavoriteItem[]>([])

  function isFavorite(id: string, siteId: string) {
    return favorites.value.some(f => f.id === id && f.siteId === siteId)
  }

  function addFavorite(item: FavoriteItem) {
    if (!isFavorite(item.id, item.siteId)) {
      favorites.value.unshift(item)
    }
  }

  function removeFavorite(id: string, siteId: string) {
    const idx = favorites.value.findIndex(f => f.id === id && f.siteId === siteId)
    if (idx !== -1) {
      favorites.value.splice(idx, 1)
    }
  }

  function toggleFavorite(item: FavoriteItem) {
    if (isFavorite(item.id, item.siteId)) {
      removeFavorite(item.id, item.siteId)
    } else {
      addFavorite(item)
    }
  }

  function clearFavorites() {
    favorites.value = []
  }

  return {
    favorites,
    isFavorite,
    addFavorite,
    removeFavorite,
    toggleFavorite,
    clearFavorites,
  }
}, {
  persist: true,
})
