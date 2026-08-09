// packages/shared/src/weather/composables/useWeather.ts
// 页面层天气入口：加载（带 30 分钟缓存）+ 状态管理。
import { getWeatherAdapter } from '../adapters/factory'
import { useWeatherStore } from '../stores/weather'
import type { WeatherCity } from '../types'

export function useWeather() {
  const store = useWeatherStore()
  let loadSeq = 0

  /** 加载天气；force=true 强制刷新。返回是否成功。 */
  async function load(city?: WeatherCity | null, force = false): Promise<boolean> {
    const target = city ?? store.city
    if (!target) return false
    if (!force && store.isFresh()) return true

    // last-write-wins：连续切换城市/刷新时，丢弃过期响应，避免旧数据覆盖新数据
    const requestId = ++loadSeq
    store.setLoading(true)
    store.setError('')
    try {
      const adapter = getWeatherAdapter()
      const data = await adapter.fetchWeather(target)
      if (requestId !== loadSeq) return false
      store.setCity(target)
      store.setData(data)
      return true
    }
    catch (e: any) {
      if (requestId !== loadSeq) return false
      store.setError(e?.message || '天气获取失败，请稍后重试')
      return false
    }
    finally {
      if (requestId === loadSeq) store.setLoading(false)
    }
  }

  return { store, load }
}
