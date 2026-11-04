<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NEmpty, NIcon, NModal, NSelect, NSkeleton, useMessage } from 'naive-ui'
import { CITY_LIST, locateCity, useWeather } from '@zplayer/shared/weather'
import type { WeatherCity } from '@zplayer/shared/weather'
import {
  SunnyOutline,
  RainyOutline,
  ThunderstormOutline,
  SnowOutline,
  CloudyOutline,
  PartlySunnyOutline,
} from '@vicons/ionicons5'


defineOptions({ name: 'Weather' })

const message = useMessage()
const { store, load } = useWeather()
const data = computed(() => store.data)

// ---------- 城市选择（省 -> 市两级联动） ----------
const showCityModal = ref(false)
const selectedProvince = ref('')
const selectedCity = ref('')

const provinceOptions = computed(() => CITY_LIST.map((p) => ({ label: p.name, value: p.name })))
const cityOptions = computed(() => {
  const p = CITY_LIST.find((item) => item.name === selectedProvince.value)
  return p ? p.cities.map((c) => ({ label: c, value: c })) : []
})

function openCityPicker() {
  locatePending.value = false
  const cur = store.city
  selectedProvince.value = cur?.province || ''
  selectedCity.value = cur?.city || ''
  showCityModal.value = true
}

function onProvinceChange() {
  selectedCity.value = ''
}

function confirmCity() {
  if (!selectedProvince.value || !selectedCity.value) return
  const city: WeatherCity = { province: selectedProvince.value, city: selectedCity.value }
  showCityModal.value = false
  void applyCity(city)
}

async function applyCity(city: WeatherCity) {
  const ok = await load(city, true)
  if (!ok) message.error('天气获取失败，请稍后重试')
}

// ---------- 刷新 ----------
async function onRefresh() {
  if (!store.city) return
  const ok = await load(store.city, true)
  if (!ok) message.error('刷新失败，请稍后重试')
}


// ---------- 24 小时横向滚动（鼠标悬停滚轮左右滚动） ----------
const hourlyScrollRef = ref<HTMLElement | null>(null)

function onHourlyWheel(e: WheelEvent) {
  const el = hourlyScrollRef.value
  // 内容未溢出时不劫持滚轮，保持页面正常上下滚动
  if (!el || el.scrollWidth <= el.clientWidth + 1) return
  e.preventDefault()
  const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
  el.scrollLeft += delta + e.deltaX
}
// ---------- 自动定位（myip.ipip.net https 主用 + ip-api http IPC 降级） ----------
// IP 定位为近似值（各库可能不一致）：定位成功只预选城市，弹窗让用户确认/修正后再应用
const locating = ref(false)
const locatePending = ref(false)
async function onLocate() {
  locating.value = true
  try {
    const hit = await locateCity()
    if (hit) {
      locatePending.value = true
      selectedProvince.value = hit.province
      selectedCity.value = hit.city
      showCityModal.value = true
      message.info('IP 定位到 ' + hit.province + ' ' + hit.city + '，请确认')
    }
    else {
      message.error('定位失败，请手动选择城市')
    }
  }
  catch {
    message.error('定位失败，请手动选择城市')
  }
  finally {
    locating.value = false
  }
}

// ---------- 展示工具（统一按东八区显示，与腾讯天气数据时区一致） ----------
const WEEK = '日一二三四五六'

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function todayStr(): string {
  const now = new Date(Date.now() + 8 * 3600 * 1000)
  return now.getUTCFullYear() + '-' + pad2(now.getUTCMonth() + 1) + '-' + pad2(now.getUTCDate())
}

function dayLabel(date: string): string {
  if (date === todayStr()) return '今天'
  const parts = date.split('-').map(Number)
  return '周' + WEEK[new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay()]
}

function monthDay(date: string): string {
  const parts = date.split('-')
  return Number(parts[1]) + '/' + Number(parts[2])
}

function formatTime(ts: number): string {
  const d = new Date(ts + 8 * 3600 * 1000)
  return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes())
}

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

function aqiColor(name: string): string {
  if (name.includes('优')) return '#4caf50'
  if (name.includes('良')) return '#ffa726'
  if (name.includes('轻')) return '#f5a623'
  if (name.includes('中')) return '#ff7043'
  if (name.includes('重')) return '#e53935'
  return 'var(--text-muted)'
}

const expandedIndex = ref(-1)
function toggleIndex(i: number) {
  expandedIndex.value = expandedIndex.value === i ? -1 : i
}

const today = computed(() => data.value?.daily[0] || null)

onMounted(() => {
  if (!store.city) store.setCity({ province: '北京', city: '北京' })
  void load()
  hourlyScrollRef.value?.addEventListener('wheel', onHourlyWheel, { passive: false })
})

onBeforeUnmount(() => {
  hourlyScrollRef.value?.removeEventListener('wheel', onHourlyWheel)
})
</script>

<template>
  <div class="weather-page -no-drag">
    <header class="weather-header">
      <div class="weather-header-copy">
        <span class="weather-kicker">生活工具</span>
        <span class="weather-sep">/</span>
        <h1 class="page-title font-display">天气预报</h1>
        <span class="weather-sep weather-sep-dot">·</span>
        <p class="weather-desc">实时天气 · 24 小时逐小时 · 7 天预报</p>
      </div>
      <div class="weather-header-actions">
        <n-button size="small" quaternary :loading="locating" @click="onLocate">自动定位</n-button>
        <n-button size="small" quaternary @click="openCityPicker">切换城市</n-button>
        <n-button size="small" secondary :loading="store.loading" @click="onRefresh">刷新</n-button>
      </div>
    </header>

    <!-- 未选择城市 -->
    <div v-if="!store.city && !store.loading" class="weather-empty">
      <n-empty description="还没有选择城市">
        <template #extra>
          <n-button size="small" type="primary" @click="openCityPicker">选择城市</n-button>
          <n-button size="small" secondary :loading="locating" @click="onLocate">自动定位</n-button>
        </template>
      </n-empty>
    </div>

    <!-- 首次加载骨架 -->
    <div v-else-if="store.loading && !data" class="weather-skeleton">
      <div class="card skeleton-now">
        <div class="sk-block">
          <n-skeleton animated text style="width: 140px" />
          <n-skeleton animated text style="width: 80px" />
        </div>
        <n-skeleton animated circle style="width: 72px; height: 72px" />
      </div>
      <div class="card skeleton-row">
        <n-skeleton v-for="i in 8" :key="i" animated text style="width: 72px" />
      </div>
      <div class="card skeleton-row">
        <n-skeleton v-for="i in 7" :key="i" animated text style="width: 90%" />
      </div>
    </div>

    <!-- 加载失败（带切换城市入口） -->
    <div v-else-if="store.error && !data" class="weather-empty">
      <n-empty :description="store.error">
        <template #extra>
          <n-button size="small" type="primary" :loading="store.loading" @click="onRefresh">重试</n-button>
          <n-button size="small" secondary @click="openCityPicker">切换城市</n-button>
        </template>
      </n-empty>
    </div>

    <!-- 主内容 -->
    <template v-else-if="data">
      <!-- 气象预警 -->
      <div v-if="data.alarms.length" class="alarm-bar">
        <div class="alarm-content">
          <div v-for="(alarm, i) in data.alarms" :key="i" class="alarm-item">
            <span class="alarm-title">{{ alarm.title }}</span>
            <span class="alarm-level">{{ alarm.level }}</span>
            <span class="alarm-text">{{ alarm.text }}</span>
          </div>
        </div>
      </div>

      <!-- 当前天气 -->
      <section class="card now-card">
        <div class="now-left">
          <div class="now-city">
            <span class="now-city-name">{{ data.city.city }}</span>
            <span class="now-city-province">{{ data.city.province }}</span>
          </div>
          <div class="now-weather">
            <n-icon class="now-emoji" :component="WEATHER_ICON_COMPONENTS[weatherIcon(data.now.weather)]" size="32" />
            <span>{{ data.now.weather }}</span>
          </div>
          <div class="now-meta">
            <span v-if="data.now.windDir">风向 {{ data.now.windDir }} {{ data.now.windScale }}</span>
            <span v-if="data.now.humidity != null">湿度 {{ data.now.humidity }}%</span>
            <span v-if="data.now.aqi != null">AQI {{ data.now.aqi }}</span>
          </div>
        </div>
        <div class="now-right">
          <div class="now-temp">{{ Math.round(data.now.temp) }}°</div>
          <div v-if="data.now.aqiName" class="aqi-badge">
            <span class="aqi-name" :style="{ color: aqiColor(data.now.aqiName) }">{{ data.now.aqiName }}</span>
          </div>
        </div>
        <div class="now-footer">
          <span v-if="today && today.sunrise" class="sun-text">日出 {{ today.sunrise }}</span>
          <span v-if="today && today.sunset" class="sun-text">日落 {{ today.sunset }}</span>
          <span class="updated-text">更新于 {{ formatTime(data.updatedAt) }}</span>
        </div>
      </section>

      <!-- 24 小时 -->
      <section class="card">
        <div class="section-header">
          <h3 class="section-title font-display">24 小时预报</h3>
        </div>
        <div ref="hourlyScrollRef" class="hourly-scroll">
          <div class="hourly-list">
            <div v-for="(h, i) in data.hourly" :key="i" class="hourly-item">
              <span class="hourly-time">{{ h.time }}</span>
              <n-icon class="hourly-emoji" :component="WEATHER_ICON_COMPONENTS[weatherIcon(h.weather)]" size="18" />
              <span class="hourly-temp">{{ Math.round(h.temp) }}°</span>
              <span class="hourly-wind">{{ h.windScale }}</span>
            </div>
          </div>
        </div>
      </section>

      <!-- 7 天预报 -->
      <section class="card">
        <div class="section-header">
          <h3 class="section-title font-display">7 天预报</h3>
        </div>
        <div class="daily-list">
          <div v-for="d in data.daily" :key="d.date" class="daily-row">
            <div class="daily-left">
              <span class="daily-day">{{ dayLabel(d.date) }}</span>
              <span class="daily-date">{{ monthDay(d.date) }}</span>
            </div>
            <div class="daily-weather">
              <n-icon class="daily-emoji" :component="WEATHER_ICON_COMPONENTS[weatherIcon(d.dayWeather)]" size="18" />
              <span class="daily-text">{{ d.dayWeather }} / {{ d.nightWeather }}</span>
            </div>
            <div class="daily-temp">
              <span class="temp-max">{{ Math.round(d.tempMax) }}°</span>
              <span class="temp-min">{{ Math.round(d.tempMin) }}°</span>
            </div>
            <div v-if="d.sunrise || d.sunset" class="daily-sun">
              <span class="sun-text">↑ {{ d.sunrise || '--' }}</span>
              <span class="sun-text">↓ {{ d.sunset || '--' }}</span>
            </div>
          </div>
        </div>
      </section>

      <!-- 生活指数 -->
      <section v-if="data.indices.length" class="card">
        <div class="section-header">
          <h3 class="section-title font-display">生活指数</h3>
        </div>
        <div class="index-grid">
          <div
            v-for="(item, i) in data.indices"
            :key="item.key"
            class="index-item"
            :class="{ 'index-item--open': expandedIndex === i }"
            @click="toggleIndex(i)"
          >
            <div class="index-head">
              <span class="index-name">{{ item.name }}</span>
              <span class="index-level">{{ item.level }}</span>
            </div>
            <div v-if="expandedIndex === i && item.detail" class="index-detail">{{ item.detail }}</div>
          </div>
        </div>
      </section>

      <!-- 尾号限行 -->
      <div v-if="data.tailNumber" class="tail-bar">
        <span class="tail-label">今日尾号限行</span>
        <span class="tail-value">{{ data.tailNumber }}</span>
      </div>
    </template>

    <!-- 城市选择弹窗：必须嵌在根 div 内，保持单根模板。
         Vue Transition 在包住 KeepAlive 路由时要求子组件是单个 element 节点，
         多根（含 n-modal 这类 fragment 兄弟）会让 Transition 拒绝动画并吞掉整个组件。 -->
    <n-modal
      v-model:show="showCityModal"
      preset="dialog"
      title="切换城市"
      positive-text="确定"
      negative-text="取消"
      :positive-button-props="{ disabled: !selectedProvince || !selectedCity }"
      @positive-click="confirmCity"
      @negative-click="showCityModal = false"
    >
      <div class="city-form">
        <div v-if="locatePending" class="locate-hint">IP 定位为近似结果，可修改后确认</div>
        <div class="form-field">
          <label class="field-label">省份</label>
          <n-select v-model:value="selectedProvince" :options="provinceOptions" filterable placeholder="选择省份" @update:value="onProvinceChange" />
        </div>
        <div class="form-field">
          <label class="field-label">城市</label>
          <n-select v-model:value="selectedCity" :options="cityOptions" filterable :disabled="!selectedProvince" placeholder="选择城市" />
        </div>
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
.weather-page {
  padding: 24px;
  max-width: 980px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.weather-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 2px;
}
.weather-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.weather-kicker {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.weather-sep {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.weather-sep-dot {
  font-size: 14px;
}
.page-title {
  flex-shrink: 0;
  margin: 0;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: var(--tracking-tighter);
  color: var(--text-primary);
}
.weather-desc {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--text-secondary);
}
.weather-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.card {
  padding: 16px 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

/* 气象预警 */
.alarm-bar {
  padding: 14px 18px;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  background: var(--warning-bg);
  border: 1px solid var(--warning-border);
  border-radius: var(--radius-md);
}
.alarm-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.alarm-item {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 10px;
  font-size: 12px;
  line-height: 1.6;
}
.alarm-title {
  font-weight: 700;
  color: var(--warning-fg);
}
.alarm-level {
  font-weight: 600;
  color: var(--warning-fg);
  background: var(--warning-bg-strong);
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
}
.alarm-text {
  color: var(--text-secondary);
  flex-basis: 100%;
}

/* 当前天气 */
.now-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px 24px;
}
.now-left {
  flex: 1;
  min-width: 220px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.now-city {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.now-city-name {
  font-size: 20px;
  font-weight: 800;
  color: var(--text-primary);
}
.now-city-province {
  font-size: 12px;
  color: var(--text-muted);
}
.now-weather {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 15px;
  color: var(--text-secondary);
}
.now-emoji {
  font-size: 18px;
}
.now-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  font-size: 12px;
  color: var(--text-muted);
}
.now-right {
  display: flex;
  align-items: center;
  gap: 16px;
}
.now-temp {
  font-size: 48px;
  font-weight: 500;
  line-height: 1;
  color: var(--text-primary);
  letter-spacing: var(--tracking-tighter);
  font-variant-numeric: tabular-nums;
}
.aqi-badge {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aqi-name {
  font-size: 14px;
  font-weight: 700;
}
.now-footer {
  flex-basis: 100%;
  display: flex;
  align-items: center;
  gap: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-muted);
}
.updated-text {
  margin-left: auto;
}

/* section */
.section-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}
.section-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}

/* 24 小时 */
.hourly-scroll {
  overflow-x: auto;
  overflow-y: hidden;
  padding-bottom: 8px;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--text-muted) 40%, transparent) transparent;
}
.hourly-scroll::-webkit-scrollbar {
  height: 6px;
}
.hourly-scroll::-webkit-scrollbar-track {
  background: transparent;
}
.hourly-scroll::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--text-muted) 40%, transparent);
  border-radius: 999px;
}
.hourly-scroll::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--text-muted) 70%, transparent);
}
.hourly-list {
  display: flex;
  gap: 10px;
  min-width: max-content;
}
.hourly-item {
  flex-shrink: 0;
  width: 74px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 12px 6px;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}
.hourly-time {
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.hourly-emoji {
  font-size: 22px;
}
.hourly-temp {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}
.hourly-wind {
  font-size: 11px;
  color: var(--text-muted);
}

/* 7 天 */
.daily-list {
  display: flex;
  flex-direction: column;
}
.daily-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
}
.daily-row:last-child {
  border-bottom: none;
}
.daily-left {
  width: 72px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.daily-day {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
}
.daily-date {
  font-size: 11px;
  color: var(--text-muted);
}
.daily-weather {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.daily-emoji {
  font-size: 18px;
  flex-shrink: 0;
}
.daily-text {
  font-size: 13px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.daily-temp {
  width: 84px;
  display: flex;
  align-items: baseline;
  gap: 6px;
  justify-content: flex-end;
}
.temp-max {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
}
.temp-min {
  font-size: 12px;
  color: var(--text-muted);
}
.daily-sun {
  width: 96px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}
.sun-text {
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

/* 生活指数 */
.index-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 10px;
}
.index-item {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.index-item:hover {
  border-color: var(--accent);
  background: var(--bg-hover);
}
.index-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.index-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}
.index-level {
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
  white-space: nowrap;
}
.index-detail {
  margin-top: 8px;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.6;
}

/* 尾号限行 */
.tail-bar {
  padding: 12px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: rgba(255, 167, 38, 0.1);
  border: 1px solid rgba(255, 167, 38, 0.3);
  border-radius: var(--radius-md);
}
.tail-label {
  font-size: 13px;
  color: var(--text-secondary);
}
.tail-value {
  font-size: 15px;
  font-weight: 700;
  color: #ff9800;
}

/* 空 / 错误 / 骨架 */
.weather-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 80px 24px;
}
.weather-skeleton {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.skeleton-now {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.sk-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.skeleton-row {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
}

/* 城市选择 */
.city-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-top: 4px;
}
.locate-hint {
  font-size: 12px;
  color: var(--text-muted);
  background: var(--bg-elevated);
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
  padding: 8px 10px;
}
.form-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}
</style>
