<template>
  <ComicReader
    v-if="kind === 'comic'"
    :detail="detail"
    :pages="pages"
    :source-id="sourceId"
    :resource-id="resourceId"
    @progress="onProgress"
  />
  <PictureReader
    v-else-if="kind === 'picture'"
    :detail="detail"
    :pages="pages"
    :source-id="sourceId"
    :resource-id="resourceId"
    @progress="onProgress"
  />
  <ArticleReader
    v-else
    :detail="detail"
    :pages="pages"
    :source-id="sourceId"
    :resource-id="resourceId"
    @progress="onProgress"
  />
</template>

<script setup lang="ts">
import type { ContentDetail, ContentPage, ContentKind } from '@/content/types'
import ComicReader from './ComicReader.vue'
import PictureReader from './PictureReader.vue'
import ArticleReader from './ArticleReader.vue'

defineProps<{
  kind: ContentKind
  detail: ContentDetail | null
  pages: ContentPage[]
  sourceId: string
  resourceId: string
}>()

const emit = defineEmits<{
  (e: 'progress', payload: { page: number, progress: number }): void
}>()

function onProgress(p: { page: number, progress: number }) {
  emit('progress', p)
}
</script>
