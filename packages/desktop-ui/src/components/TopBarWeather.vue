<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { locateCity, useWeather } from '@zplayer/shared/weather'
import { NIcon } from 'naive-ui'
import {
  SunnyOutline,
  RainyOutline,
  ThunderstormOutline,
  SnowOutline,
  CloudyOutline,
  PartlySunnyOutline,
} from '@vicons/ionicons5'

const router = useRouter()
const { store, load } = useWeather()
const data = computed(() => store.data)

const cityName = computed(() => store.city?.city || data.value?.city.city || '天气')

const WEATHER_ICON: Array<[string, string]> = [
  ['晴', 'sunny'],
  ['雷阵雨', 'thunder'],
  ['暴雨', 'thunder'],
  ['大雨', 'rain'],
  ['中雨', 'rain'],
  ['小雨', 'rain'],
  ['阵雨', 'rain'],
  ['雨夹雪', 'snow'],
  ['大雪', 'snow'],
  ['中雪', 'snow'],
  ['小雪', 'snow'],
  ['霜冻', 'snow'],
  ['雪', 'snow'],
  ['雾', 'fog'],
  ['阴', 'cloud'],
  ['多云', 'partly'],
]

function weatherIcon(text: string): string {
  for (const [key, icon] of WEATHER_ICON) {
    if (text.includes(key)) return icon
  }
  return 'partly'
}

const WEATHER_ICON_COMPONENTS: Record<string, any> = {
  sunny: SunnyOutline,
  rain: RainyOutline,
  thunder: ThunderstormOutline,
  snow: SnowOutline,
  fog: CloudyOutline,
  cloud: CloudyOutline,
  partly: PartlySunnyOutline,
}

const iconName = computed(() => (data.value ? weatherIcon(data.value.now.weather) : 'partly'))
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
    <n-icon class="tw-emoji" :component="WEATHER_ICON_COMPONENTS[iconName]" size="16" />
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
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: 12px;
  transition: background-color 0.15s, color 0.15s, box-shadow 0.15s;
  flex-shrink: 0;
}
.tb-weather:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
  box-shadow: inset 0 0 0 1px var(--border-hover);
}
.tw-emoji {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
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
