import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { Channel } from '@zplayer/shared/live'

export const useChannelStore = defineStore('channel', () => {
  const channels = ref<Channel[]>([])

  const groups = computed(() => {
    const set = new Set(channels.value.map(c => c.group))
    return Array.from(set)
  })

  function getChannelsByGroup(group: string) {
    return channels.value.filter(c => c.group === group)
  }

  function getChannelById(id: string) {
    return channels.value.find(c => c.id === id)
  }

  function setChannels(list: Channel[]) {
    channels.value = list
  }

  function clearChannels() {
    channels.value = []
  }

  function removeChannelsBySource(sourceId: string) {
    channels.value = channels.value.filter(c => c.iptvSourceId !== sourceId)
  }

  return {
    channels,
    groups,
    getChannelsByGroup,
    getChannelById,
    setChannels,
    clearChannels,
    removeChannelsBySource,
  }
}, {
  persist: true,
})
