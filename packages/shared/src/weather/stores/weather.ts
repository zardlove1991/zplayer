// packages/shared/src/weather/stores/weather.ts
// 天气 store：保存用户选择的城市 + 最近一次天气快照（持久化，离线可看上次数据）。
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { WeatherCity, WeatherData } from '../types'

/** 缓存有效期：30 分钟内不重复拉取 */
export const WEATHER_CACHE_MS = 30 * 60 * 1000

export const useWeatherStore = defineStore('weather', () => {
  const city = ref<WeatherCity | null>(null)
  const data = ref<WeatherData | null>(null)
  const loading = ref(false)
  const error = ref('')

  function setCity(c: WeatherCity | null) {
    city.value = c
  }

  function setData(d: WeatherData | null) {
    data.value = d
    error.value = ''
  }

  function setLoading(v: boolean) {
    loading.value = v
  }

  function setError(e: string) {
    error.value = e
  }

  function isFresh(): boolean {
    return !!data.value && Date.now() - data.value.updatedAt < WEATHER_CACHE_MS
  }

  return { city, data, loading, error, setCity, setData, setLoading, setError, isFresh }
}, {
  persist: {
    paths: ['city', 'data'],
  },
})
