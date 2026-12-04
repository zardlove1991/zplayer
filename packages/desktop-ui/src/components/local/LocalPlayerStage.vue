<script setup lang="ts">
// 本地 / WebDAV / 网盘文件的统一播放舞台：走项目内置 DPlayer（与主播放页共用
// createDPlayerLoader），代替裸 <video>——控件、全屏、音量手感与项目其余播放器一致。
// 父组件只关心「播哪个 URL、从哪续播、出了什么错」，hls.js 生命周期全在本组件内。
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { createDPlayerLoader } from '@zplayer/app-core/utils/createDPlayerLoader'

interface LocalStageError {
  /** HLS 网络错误的 HTTP 状态码（403/410 多为网盘直链过期） */
  httpStatus?: number
  /** 浏览器无法解码该封装/编码（MEDIA_ERR_DECODE 或 hls mediaError 恢复失败） */
  decode?: boolean
}

const props = withDefaults(defineProps<{
  url: string
  /** 初始续播点（秒）；0 不快进 */
  seek?: number
  /**
   * 播放类型。代理 URL（/dav?... /media?path=... /drive?...）路径里没有扩展名，
   * loader 猜不出来，必须按源文件类型显式告知。
   */
  kind?: 'auto' | 'direct' | 'hls'
}>(), { seek: 0, kind: 'auto' })

const emit = defineEmits<{
  (e: 'metadata', video: HTMLVideoElement): void
  (e: 'timeupdate', video: HTMLVideoElement): void
  (e: 'ended'): void
  (e: 'error', payload: LocalStageError): void
}>()

const host = ref<HTMLElement | null>(null)
let loader: Awaited<ReturnType<typeof createDPlayerLoader>> | null = null
let seq = 0

// 本地 / WebDAV / 网盘文件是自己的媒体，不存在 feifei/ffzy 那类 CDN 广告注入，
// 不接 ad-strip loader（也就不把 hls.js 静态拖进本页面 chunk）。
// 媒体错误恢复次数（换片重置）：无限 recover 会陷入重拉死循环
let mediaRecoveries = 0

function teardown() {
  try { loader?.destroy() } catch { /* 已销毁 */ }
  loader = null
}

async function mount(url: string) {
  const my = ++seq
  const el = host.value
  if (!el || !url) return
  teardown()
  mediaRecoveries = 0
  try {
    const inst = await createDPlayerLoader({
      container: el,
      url,
      seek: props.seek,
      kind: props.kind,
      // desktop 为完整 Chromium，媒体直连，无需再套一层代理
      proxyUrl: u => u,
      adStripLoader: undefined,
      onMetadata: ({ video }) => {
        if (my !== seq) return
        // 续播必须在 metadata 之后设置，提前写 currentTime 会被 seek 丢弃
        if (props.seek > 0) video.currentTime = props.seek
        emit('metadata', video)
      },
      onTimeUpdate: ({ video }) => {
        if (my !== seq) return
        emit('timeupdate', video)
      },
      onEnded: () => {
        if (my === seq) emit('ended')
      },
      onHlsError: ({ type, httpStatus }, actions) => {
        if (my !== seq) return
        if (type === 'mediaError') {
          mediaRecoveries++
          if (mediaRecoveries <= 2) {
            actions.recoverMedia(false)
            return
          }
          emit('error', { decode: true })
          return
        }
        emit('error', { httpStatus })
      },
      onFatalError: () => {
        if (my !== seq) return
        const code = el.querySelector('video')?.error?.code
        emit('error', { decode: code === 4 })
      },
      sessionToken: my,
    })
    // await 窗口内用户已换片（url 变了）：迟到的实例就地销毁，绝不让两个 DPlayer 挂同一容器
    if (my !== seq) {
      try { inst.destroy() } catch { /* 已销毁 */ }
      return
    }
    loader = inst
    // 点开即播（等价原生的 <video autoplay>）；HLS 由 loader 在 manifest 解析后自己起播。
    // DPlayer.play() 内部已 catch 自动播放被拒，这里再包一层防构造期异常。
    try { inst.player.play() }
    catch { /* 播放器还没就绪，控件可手动播放 */ }
  }
  catch {
    if (my !== seq) return
    // 格式不支持 / 环境不支持 HLS 时 loader 已走过 onFatalError；这里只兜构造异常
    emit('error', {})
  }
}

onMounted(() => { void mount(props.url) })

// 换片 / 换播放类型：loader 内部不能安全热切，销毁重建（DPlayer.destroy 会清空容器）
watch(
  [() => props.url, () => props.kind],
  ([url]) => { void mount(url) },
)

onUnmounted(() => {
  seq++
  teardown()
})
</script>

<template>
  <div ref="host" class="lp-player-host" />
</template>

<style scoped>
.lp-player-host {
  width: 100%;
  height: 100%;
}
.lp-player-host :deep(.dplayer),
.lp-player-host :deep(.dplayer-video-wrap),
.lp-player-host :deep(.dplayer-video) {
  width: 100%;
  height: 100%;
}
</style>