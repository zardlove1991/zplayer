<template>
  <view
    :prop="payload"
    :change:prop="renderScript.paginate"
    style="position: absolute; display: none; top: -9999px; left: -9999px"
  />
</template>

<script lang="ts">
/**
 * Bridge component for the pagination engine.
 *
 * - On H5: renderjs is NOT supported, pagination runs directly in the parent
 * - On APP: renderjs runs in the webview layer with DOM access
 *
 * Communication:
 *   Parent → This: pass data via :prop="payload"
 *   This → Parent: emit via $ownerInstance.callMethod()
 */
export default {
  props: {
    payload: {
      type: Object,
      default: () => ({}),
    },
  },
  methods: {
    onPaginated(result: any) {
      this.$emit('paginated', result)
    },
  },
}
</script>

<script module="renderScript" lang="renderjs">
import { paginate } from '@/composables/novel-reader-engine'

export default {
  data() {
    return {
      pageWidth: 0,
      pageHeight: 0,
      statusBarHeight: 0,
      bookOption: {},
    }
  },
  methods: {
    paginate(newVal) {
      if (!newVal?.data?.content) return

      const { pageWidth, pageHeight, statusBarHeight, measuredHeight, bookOption } = newVal.options
      this.pageWidth = pageWidth
      this.pageHeight = pageHeight
      this.statusBarHeight = statusBarHeight
      this.bookOption = bookOption

      const { content, title } = newVal.data
      const opts = bookOption

      const width = pageWidth - opts.lrPadding * 2
      // 优先用父组件实测的文字区高度，拿不到时再走静态估算
      const height = measuredHeight
        || (pageHeight - statusBarHeight - opts.topPadding - opts.bottomPadding - opts.infoHeight)

      try {
        const pages = paginate(content, {
          width,
          height,
          fontSize: opts.fontSize,
          lineHeight: opts.lineHeight,
          title: title || '',
          titleSize: opts.titleSize,
          titleLineHeight: opts.lineHeight * 1.1,
          titleWeight: '500',
          pGap: opts.pGap,
          titleGap: opts.pGap,
          fontFamily: opts.fontFamily || 'PingFang SC, sans-serif',
          indent: opts.indent || 2,
        })

        this.$ownerInstance.callMethod('onPaginated', {
          id: newVal.id,
          pages,
        })
      } catch (e: any) {
        console.error('[ReaderRenderjs] paginate error:', e)
        this.$ownerInstance.callMethod('onPaginated', {
          id: newVal.id,
          pages: [],
          error: String(e?.message || e),
        })
      }
    },
  },
}
</script>
