<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { locateCity, useWeather } from '@zplayer/shared/weather'

const router = useRouter()
const { store, load } = useWeather()
const data = computed(() => store.data)

const cityName = computed(() => store.city?.city || data.value?.city.city || '天气')

const WEATHER_EMOJI: Array<[string, string]> = [
  ['晴', '☀️'],
  ['雷阵雨', '⛈️'],
  ['暴雨', '⛈️'],
  ['大雨', '🌧️'],
  ['中雨', '🌧️'],
  ['小雨', '🌧️'],
  ['阵雨', '🌦️'],
  ['雨夹雪', '🌨️'],
  ['大雪', '❄️'],
  ['中雪', '🌨️'],
  ['小雪', '🌨️'],
  ['霜冻', '🌨️'],
  ['雪', '🌨️'],
  ['雾', '🌫️'],
  ['阴', '☁️'],
  ['多云', '⛅'],
]

function weatherEmoji(text: string): string {
  for (const [key, emoji] of WEATHER_EMOJI) {
    if (text.includes(key)) return emoji
  }
  return '🌤️'
}

const displayEmoji = computed(() => (data.value ? weatherEmoji(data.value.now.weather) : '🌤️'))
const displayTemp = computed(() => (data.value ? `${Math.round(data.value.now.temp)}°` : ''))
const title = computed(() => (data.value ? `${cityName.value} ${data.value.now.weather} ${displayTemp.value}，点击查看详情` : '天气预报'))

onMounted(async () => {
  // 每次进入系统自动定位一次：命中则直接应用当地城市并拉取天气，失败回退已有城市
  const hit = await locateCity()
  if (hit) {
    store.setCity(hit)
    await load(hit, true)
  }
  else if (store.city) {
    void load()
  }
})
</script>

<template>
  <button class="tb-weather" :title="title" @click="router.push('/weather')">
    <span class="tw-emoji">{{ displayEmoji }}</span>
    <span v-if="displayTemp" class="tw-temp">{{ displayTemp }}</span>
    <span class="tw-city">{{ cityName }}</span>
  </button>
</template>

<style scoped>
.tb-weather {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  transition: all 0.15s;
  flex-shrink: 0;
}
.tb-weather:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.tw-emoji {
  font-size: 15px;
  line-height: 1;
}
.tw-temp {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}
.tw-city {
  max-width: 72px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-muted);
}
</style>
