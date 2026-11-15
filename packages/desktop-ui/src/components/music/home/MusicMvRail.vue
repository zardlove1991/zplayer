<script setup lang="ts">
import type { MusicMvItem } from '@zplayer/shared/music'
import MvCard from '@/components/music/MvCard.vue'

/** MV rail：5 列宽卡网格，复用旧库页 MvCard（含真封面/播放量角标/时长 chip/hover 播放钮）。
 *  v2 设计为固定 10 条 rail（无滚动加载），点击播放走 MvPlayerModal。 */
defineProps<{ mvs: MusicMvItem[] }>()
const emit = defineEmits<{ play: [mv: MusicMvItem] }>()
</script>

<template>
  <div class="mvs">
    <MvCard v-for="mv in mvs" :key="mv.id" :mv="mv" @play="emit('play', mv)" />
  </div>
</template>

<style scoped>
/* 自适应列宽（老库页 MV 网格同款）：窄窗口自动减列；MvCard 标题自带单行钳位，行高稳定 */
.mvs { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 14px; }
</style>
