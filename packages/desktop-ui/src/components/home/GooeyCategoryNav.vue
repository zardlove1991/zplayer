<script setup lang="ts">
/**
 * 首页分类导航 —— TabBar 契约适配器：把共享 Home 的 {key,label}[] + v-model(key)
 * 映射到 GooeyNav 的索引模型（液态胶囊切换动效）。主题色跟随 setting store 的
 * 主题色预设（hex 喂给 shader，主题切换时 settings 重建 → 液滴颜色随之刷新）。
 */
import { computed, ref, watch } from 'vue'
import { useSettingStore, themeColorOptions } from '@zplayer/shared/video'
import GooeyNav from './GooeyNav.vue'

const props = defineProps<{ tabs: { key: string, label: string, count?: number }[] }>()
const model = defineModel<string>({ required: true })

const settingStore = useSettingStore()
/** 当前主题色的 hex（shader 需要具体色值；未匹配预设时回退 --accent 默认绿） */
const accentHex = computed(() => {
  const opt = themeColorOptions.find(c => c.value === settingStore.themeColorValue)
  return opt?.primary ?? '#10b981'
})

const items = computed(() => props.tabs.map(t => ({ label: t.label })))
const idx = ref(0)
watch(() => [props.tabs, model.value] as const, () => {
  const i = props.tabs.findIndex(t => t.key === model.value)
  idx.value = i >= 0 ? i : 0
}, { immediate: true })

function onChange(i: number) {
  const t = props.tabs[i]
  if (t) model.value = t.key
}
</script>

<template>
  <GooeyNav
    class="home-gooey-nav"
    :items="items"
    v-model:active-index="idx"
    size="sm"
    :color="accentHex"
    :gooeyness="0.55"
    @change="onChange"
  />
</template>

<style>
/* 单行横向滚动条形态（43 个分类一行放不下）：滚动器是 gooey 内层 list——
   外层滚动会连 canvas 的 ±72px 飞溅余量一起垂直裁切（overflow 轴联动）。
   引擎内建 scroll 同步（量测 + overlay 对位），Home.vue 滚轮经 data-tabs-scroller 定位。 */
.home-gooey-nav {
  width: 100%;
}
.home-gooey-nav .gooey-nav__list {
  flex-wrap: nowrap;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
}
.home-gooey-nav .gooey-nav__list::-webkit-scrollbar {
  display: none;
}
</style>
