<script lang="ts" setup>
import AudioMiniPlayer from '@/components/audio/AudioMiniPlayer.vue'

const isMusicEnabled = !!(__MUSIC__)
const isAudioEnabled = !!(__AUDIO__)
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
  <slot />
  <MiniPlayer v-if="isMusicEnabled" />
  <AudioMiniPlayer v-if="isAudioEnabled" />
  <VideoMiniPlayerHost />
</template>
