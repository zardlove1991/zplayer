<script lang="ts" setup>
import { useTheme } from '@/composables/useTheme'
import { useMusicStore } from '@zplayer/shared/music'
import AudioMiniPlayer from '@/components/audio/AudioMiniPlayer.vue'

const { theme, themeVars } = useTheme()
const musicStore = useMusicStore()
const isMusicEnabled = !!(__MUSIC__)
const isAudioEnabled = !!(__AUDIO__)

function resolveTab(): string {
  const pages = getCurrentPages()
  const route = pages[pages.length - 1]?.route || ''
  if (route.includes('pages/favorites'))
    return 'star'
  if (route.includes('pages/live'))
    return 'live'
  if (route.includes('pages/my'))
    return 'user'
  return 'home'
}

const currentTab = ref(resolveTab())

onShow(() => {
  currentTab.value = resolveTab()
})

const tabUrlMap: Record<string, string> = {
  home: '/pages/index/index',
  star: '/pages/favorites/index',
  live: '/pages/live/index',
  user: '/pages/my/index',
}

function handleTabChange({ value }: { value: string }) {
  if (value === currentTab.value) return
  uni.switchTab({ url: tabUrlMap[value] })
}

onMounted(() => {
  // #ifdef APP-PLUS
  uni.hideTabBar()
  // #endif
})
</script>

<script lang="ts">
export default {
  options: {
    addGlobalClass: true,
    virtualHost: true,
    styleIsolation: 'shared',
  },
}
</script>

<template>
  <wd-config-provider :theme="theme" :theme-vars="themeVars">
    <!-- 平板铺满形态：内容区全宽（网格 auto-fill 自适应列数，见 utils/tablet.ts） -->
    <view class="app-shell">
      <slot />
    </view>
    <MiniPlayer v-if="isMusicEnabled" />
    <AudioMiniPlayer v-if="isAudioEnabled" />
    <VideoMiniPlayerHost />
    <wd-tabbar
      :model-value="currentTab"
      fixed
      safe-area-inset-bottom
      bordered
      @change="handleTabChange"
    >
      <wd-tabbar-item name="home" title="首页" icon="home" />
      <wd-tabbar-item name="star" title="收藏" icon="star" />
      <wd-tabbar-item name="live" title="直播" icon="play-circle-stroke" />
      <wd-tabbar-item name="user" title="我的" icon="user" />
    </wd-tabbar>
  </wd-config-provider>
</template>

<style lang="scss" scoped>
.app-shell {
  width: 100%;
}
</style>
