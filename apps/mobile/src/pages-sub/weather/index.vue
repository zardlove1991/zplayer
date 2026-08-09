<script setup lang="ts">
import { CITY_LIST, matchCity, useWeather } from '@zplayer/shared/weather'
import type { WeatherCity } from '@zplayer/shared/weather'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '天气预报', navigationStyle: 'custom' },
})

const { statusBarHeight } = useStatusBar()
const { store, load } = useWeather()

// ---------- 城市选择（省份 → 城市两级 action-sheet） ----------
const showProvinceSheet = ref(false)
const showCitySheet = ref(false)
const selectedProvince = ref('')

const currentProvinceCities = computed(() => {
  const p = CITY_LIST.find((item) => item.name === selectedProvince.value)
  return p ? p.cities : []
})

function onBack() {
  uni.navigateBack()
}

function openCityPicker() {
  showProvinceSheet.value = true
}

function onSelectProvince(name: string) {
  selectedProvince.value = name
  showProvinceSheet.value = false
  showCitySheet.value = true
}

function onSelectCity(name: string) {
  const city: WeatherCity = { province: selectedProvince.value, city: name }
  showCitySheet.value = false
  store.setCity(city)
  load(city, true)
}

function onRefresh() {
  load(store.city, true)
}

// ---------- 自动定位 ----------
// H5 用 ip-api 免费接口（HTTP + CORS 可用）；APP 端明文 HTTP 会被系统拦截，
// 因此 APP 端提示手动选择，不请求。
function onLocate() {
  // #ifdef H5
  uni.request({
    url: 'http://ip-api.com/json/?lang=zh-CN&fields=status,regionName,city',
    method: 'GET',
    success: async (res: any) => {
      let hit: WeatherCity | null = null
      try {
        const body = typeof res.data === 'string' ? JSON.parse(res.data) : res.data
        if (body?.status === 'success') {
          const region = String(body.regionName || '')
          const city = String(body.city || '')
          hit = matchCity(region, city)
          if (!hit) hit = matchCity(region, region)
          if (!hit) {
            // 区县级结果（如 西城区）：回退到该省第一个城市
            const province = CITY_LIST.find((p) =>
              region.includes(p.name) || p.name.includes(region.replace(/省|市$/, '')),
            )
            if (province && province.cities.length) hit = { province: province.name, city: province.cities[0] }
          }
        }
      }
      catch {
        hit = null
      }
      if (hit) {
        store.setCity(hit)
        await load(hit, true)
      }
      else {
        uni.showToast({ title: '定位失败，请手动选择城市', icon: 'none' })
      }
    },
    fail: () => {
      uni.showToast({ title: '定位失败，请手动选择城市', icon: 'none' })
    },
  })
  // #endif
  // #ifndef H5
  uni.showToast({ title: 'APP 暂不支持自动定位，请手动选择', icon: 'none' })
  // #endif
}

// ---------- 展示工具 ----------
const WEEK = '日一二三四五六'

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function todayStr(): string {
  const now = new Date(Date.now() + 8 * 3600 * 1000)
  return `${now.getUTCFullYear()}-${pad2(now.getUTCMonth() + 1)}-${pad2(now.getUTCDate())}`
}

function dayLabel(date: string): string {
  if (date === todayStr()) return '今天'
  const [y, m, d] = date.split('-').map(Number)
  return `周${WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`
}

function monthDay(date: string): string {
  const [, m, d] = date.split('-')
  return `${Number(m)}/${Number(d)}`
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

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
  ['雾', '🌫️'],
  ['霾', '🌫️'],
  ['阴', '☁️'],
  ['多云', '⛅'],
]

function weatherEmoji(text: string): string {
  for (const [key, emoji] of WEATHER_EMOJI) {
    if (text.includes(key)) return emoji
  }
  return '🌤️'
}

function aqiColor(name: string): string {
  if (name.includes('优')) return '#4caf50'
  if (name.includes('良')) return '#ffa726'
  if (name.includes('轻')) return '#f5a623'
  if (name.includes('中')) return '#ff7043'
  if (name.includes('重')) return '#e53935'
  return 'var(--zy-text-dim)'
}

const expandedIndex = ref(-1)
function toggleIndex(i: number) {
  expandedIndex.value = expandedIndex.value === i ? -1 : i
}

onMounted(() => {
  if (!store.city) store.setCity({ province: '北京', city: '北京' })
  load()
})
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="nav-bar">
      <view class="back-btn" @tap="onBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="nav-title">天气预报</text>
      <view class="nav-right">
        <view class="nav-icon-btn" @tap="onRefresh">
          <wd-icon name="refresh" size="20px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <!-- 首次加载中 -->
    <view v-if="store.loading && !store.data" class="empty-state">
      <text class="empty-text">天气加载中…</text>
    </view>

    <!-- 首次加载失败 -->
    <view v-else-if="store.error && !store.data" class="empty-state">
      <text class="empty-text">{{ store.error }}</text>
      <view class="empty-btn" @tap="onRefresh">
        <text class="empty-btn-text">重试</text>
      </view>
    </view>

    <template v-else-if="store.data">
      <!-- 当前天气 -->
      <view class="now-card">
        <view class="now-top">
          <view class="now-left">
            <view class="city-row">
              <text class="city-name">{{ store.data.city.city }}</text>
              <text class="city-province">{{ store.data.city.province }}</text>
            </view>
            <text class="now-weather">{{ store.data.now.weather }}</text>
            <view class="now-meta">
              <text class="meta-text">更新 {{ formatTime(store.data.updatedAt) }}</text>
              <text class="meta-text">风 {{ store.data.now.windDir }} {{ store.data.now.windScale }}级</text>
            </view>
          </view>
          <view class="now-right">
            <text class="temp">{{ store.data.now.temp }}°</text>
            <view v-if="store.data.now.aqi != null" class="aqi-badge">
              <text class="aqi-name" :style="{ color: aqiColor(store.data.now.aqiName) }">{{ store.data.now.aqiName }}</text>
              <text class="aqi-value">AQI {{ store.data.now.aqi }}</text>
            </view>
          </view>
        </view>
        <view class="now-actions">
          <view class="action-btn" @tap="onLocate">
            <wd-icon name="search" size="14px" color="var(--zy-accent)" />
            <text class="action-text">定位</text>
          </view>
          <view class="action-btn" @tap="openCityPicker">
            <wd-icon name="swap" size="14px" color="var(--zy-accent)" />
            <text class="action-text">切换城市</text>
          </view>
        </view>
      </view>

      <!-- 预警 -->
      <view v-if="store.data.alarms.length" class="alarm-bar">
        <wd-icon name="info-circle" size="16px" color="#e53935" />
        <view class="alarm-content">
          <text v-for="(alarm, i) in store.data.alarms" :key="i" class="alarm-text">{{ alarm.title }}</text>
        </view>
      </view>

      <!-- 24 小时 -->
      <view class="section">
        <view class="section-title">24 小时预报</view>
        <scroll-view scroll-x class="hourly-scroll" :show-scrollbar="false">
          <view class="hourly-list">
            <view v-for="(h, i) in store.data.hourly" :key="i" class="hourly-item">
              <text class="hourly-time">{{ h.time }}</text>
              <text class="hourly-emoji">{{ weatherEmoji(h.weather) }}</text>
              <text class="hourly-temp">{{ h.temp }}°</text>
            </view>
          </view>
        </scroll-view>
      </view>

      <!-- 7 天 -->
      <view class="section">
        <view class="section-title">7 天预报</view>
        <view v-for="d in store.data.daily" :key="d.date" class="daily-row">
          <view class="daily-left">
            <text class="daily-day">{{ dayLabel(d.date) }}</text>
            <text class="daily-date">{{ monthDay(d.date) }}</text>
          </view>
          <view class="daily-weather">
            <text class="daily-emoji">{{ weatherEmoji(d.dayWeather) }}</text>
            <text class="daily-text">{{ d.dayWeather }}</text>
          </view>
          <view class="daily-weather">
            <text class="daily-emoji">{{ weatherEmoji(d.nightWeather) }}</text>
            <text class="daily-text">{{ d.nightWeather }}</text>
          </view>
          <view class="daily-temp">
            <text class="temp-max">{{ d.tempMax }}°</text>
            <text class="temp-min">{{ d.tempMin }}°</text>
          </view>
          <view class="daily-sun">
            <text class="sun-text">↑{{ d.sunrise }}</text>
            <text class="sun-text">↓{{ d.sunset }}</text>
          </view>
        </view>
      </view>

      <!-- 生活指数 -->
      <view class="section">
        <view class="section-title">生活指数（点击展开详情）</view>
        <view class="index-grid">
          <view
            v-for="(item, i) in store.data.indices"
            :key="item.key"
            class="index-item"
            :class="{ expanded: expandedIndex === i }"
            @tap="toggleIndex(i)"
          >
            <text class="index-name">{{ item.name }}</text>
            <text class="index-level">{{ item.level }}</text>
            <text v-if="expandedIndex === i" class="index-detail">{{ item.detail }}</text>
          </view>
        </view>
      </view>

      <!-- 尾号限行 -->
      <view v-if="store.data.tailNumber" class="tail-bar">
        <text class="tail-label">今日尾号限行</text>
        <text class="tail-value">{{ store.data.tailNumber }}</text>
      </view>
    </template>

    <!-- 省份选择 -->
    <wd-action-sheet v-model="showProvinceSheet" title="选择省份" :close-on-click-action="false">
      <scroll-view scroll-y class="picker-scroll">
        <view
          v-for="p in CITY_LIST"
          :key="p.name"
          class="picker-row"
          :class="{ active: p.name === selectedProvince }"
          @tap="onSelectProvince(p.name)"
        >
          <text class="picker-text">{{ p.name }}</text>
          <wd-icon v-if="p.name === selectedProvince" name="check" size="16px" color="var(--zy-accent)" />
        </view>
      </scroll-view>
      <wd-gap :height="50" />
    </wd-action-sheet>

    <!-- 城市选择 -->
    <wd-action-sheet v-model="showCitySheet" :title="`选择 ${selectedProvince} 的城市`" :close-on-click-action="false">
      <scroll-view scroll-y class="picker-scroll">
        <view
          v-for="c in currentProvinceCities"
          :key="c"
          class="picker-row"
          :class="{ active: c === store.data?.city.city }"
          @tap="onSelectCity(c)"
        >
          <text class="picker-text">{{ c }}</text>
          <wd-icon v-if="c === store.data?.city.city" name="check" size="16px" color="var(--zy-accent)" />
        </view>
      </scroll-view>
      <wd-gap :height="50" />
    </wd-action-sheet>
  </view>
</template>

<style lang="scss" scoped>
.page {
  min-height: 100vh;
  background: var(--zy-bg);
  padding-bottom: 60rpx;
}
.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 16rpx;
}
.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}
.nav-title {
  flex: 1;
  text-align: center;
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
}
.nav-right {
  width: 72rpx;
  display: flex;
  justify-content: flex-end;
}
.nav-icon-btn {
  width: 64rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}
.empty-state {
  padding: 160rpx 48rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 32rpx;
}
.empty-text {
  font-size: 28rpx;
  color: var(--zy-text-dim);
  text-align: center;
}
.empty-btn {
  padding: 16rpx 48rpx;
  border-radius: 32rpx;
  background: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.12);
  border: 1rpx solid rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.25);
}
.empty-btn-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

/* 当前天气卡片 */
.now-card {
  margin: 20rpx 32rpx;
  padding: 32rpx 32rpx 20rpx;
  background: var(--zy-bg-card);
  border-radius: 20rpx;
  border: 1rpx solid var(--zy-border);
}
.now-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
}
.city-row {
  display: flex;
  align-items: baseline;
  gap: 12rpx;
}
.city-name {
  font-size: 44rpx;
  font-weight: 800;
  color: var(--zy-text);
}
.city-province {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}
.now-weather {
  margin-top: 8rpx;
  font-size: 30rpx;
  color: var(--zy-text-secondary);
}
.now-meta {
  margin-top: 16rpx;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}
.meta-text {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}
.now-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 12rpx;
}
.temp {
  font-size: 96rpx;
  font-weight: 300;
  line-height: 1;
  color: var(--zy-text);
}
.aqi-badge {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2rpx;
}
.aqi-name {
  font-size: 24rpx;
  font-weight: 600;
}
.aqi-value {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}
.now-actions {
  margin-top: 24rpx;
  padding-top: 20rpx;
  border-top: 1rpx solid var(--zy-border);
  display: flex;
  gap: 16rpx;
}
.action-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8rpx;
  padding: 16rpx 0;
  border-radius: 12rpx;
  background: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.08);
  border: 1rpx solid rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.18);
}
.action-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

/* 预警 */
.alarm-bar {
  margin: 20rpx 32rpx;
  padding: 20rpx 24rpx;
  display: flex;
  align-items: flex-start;
  gap: 12rpx;
  background: rgba(229, 57, 53, 0.08);
  border: 1rpx solid rgba(229, 57, 53, 0.25);
  border-radius: 12rpx;
}
.alarm-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}
.alarm-text {
  font-size: 24rpx;
  color: #e53935;
  line-height: 1.5;
}

/* 通用 section */
.section {
  margin: 20rpx 32rpx;
  padding: 24rpx 28rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  border: 1rpx solid var(--zy-border);
}
.section-title {
  font-size: 24rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  letter-spacing: 2px;
  margin-bottom: 20rpx;
}

/* 24 小时 */
.hourly-scroll {
  width: 100%;
  white-space: nowrap;
}
.hourly-list {
  display: flex;
  gap: 20rpx;
}
.hourly-item {
  flex-shrink: 0;
  width: 108rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
  padding: 16rpx 0;
  border-radius: 12rpx;
  background: var(--zy-bg);
}
.hourly-time {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}
.hourly-emoji {
  font-size: 36rpx;
}
.hourly-temp {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
}

/* 7 天 */
.daily-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 20rpx 0;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
  }
}
.daily-left {
  width: 96rpx;
  display: flex;
  flex-direction: column;
  gap: 2rpx;
}
.daily-day {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text);
}
.daily-date {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}
.daily-weather {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6rpx;
  min-width: 0;
}
.daily-emoji {
  font-size: 28rpx;
}
.daily-text {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.daily-temp {
  width: 110rpx;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2rpx;
}
.temp-max {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text);
}
.temp-min {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}
.daily-sun {
  width: 88rpx;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2rpx;
}
.sun-text {
  font-size: 18rpx;
  color: var(--zy-text-dim);
}

/* 生活指数 */
.index-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 16rpx;
}
.index-item {
  width: calc(50% - 8rpx);
  padding: 20rpx;
  border-radius: 12rpx;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}
.index-name {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text);
}
.index-level {
  font-size: 22rpx;
  color: var(--zy-accent);
}
.index-detail {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  line-height: 1.6;
}

/* 尾号限行 */
.tail-bar {
  margin: 20rpx 32rpx;
  padding: 20rpx 24rpx;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: rgba(255, 167, 38, 0.1);
  border: 1rpx solid rgba(255, 167, 38, 0.3);
  border-radius: 12rpx;
}
.tail-label {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}
.tail-value {
  font-size: 26rpx;
  font-weight: 700;
  color: #ff9800;
}

/* 城市选择 */
.picker-scroll {
  height: 60vh;
}
.picker-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 26rpx 40rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
  }

  &.active {
    background: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.06);
  }
}
.picker-text {
  font-size: 28rpx;
  color: var(--zy-text);
}
</style>