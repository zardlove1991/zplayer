<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { NInput } from 'naive-ui'
import { SearchOutline } from '@vicons/ionicons5'

const router = useRouter()
const keyword = ref('')

function handleSearch() {
  const q = keyword.value.trim()
  if (q) router.push({ path: '/search', query: { q } })
}
</script>

<template>
  <n-input
    v-model:value="keyword"
    placeholder="搜索视频"
    round
    clearable
    @keyup.enter="handleSearch"
    class="search-input"
  >
    <template #prefix><SearchOutline :size="16" /></template>
  </n-input>
</template>

<style scoped>
.search-input {
  max-width: 440px;
  width: 100%;
}
</style>
