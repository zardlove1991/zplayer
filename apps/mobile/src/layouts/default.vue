<script lang="ts" setup>
const isMusicEnabled = !!(__MUSIC__)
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
  <VideoMiniPlayerHost />
</template>
