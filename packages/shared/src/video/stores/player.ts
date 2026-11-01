import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { DanmakuShieldRule } from '../../danmaku/shield'

/** 去水印处理方式：inpaint = delogo 式边界插值擦除（默认，文字真正消失，平缓背景近乎无痕）；
 *  blur = 高斯模糊遮盖（复杂运动背景的兜底，实现最稳）。 */
export type WatermarkPatchMode = 'inpaint' | 'blur'

/** 去水印区域：相对「实际画面」（<video> 元素盒内 contain 后真正有内容的部分）的归一化坐标（0~1）。
 *  归一化到画面而非元素盒，窗口缩放/全屏/换集间稳定，显示层与截图/GIF canvas 共用同一份数据。 */
export interface WatermarkRegion {
  x: number
  y: number
  w: number
  h: number
}

export const usePlayerStore = defineStore('player', () => {
  const defaultPlaybackRate = ref(1.0)
  // 音量记忆（批次 A4，desktop 消费）：默认 0.7 与 createDPlayerLoader 的
  // baseOptions.volume 现硬编码值一致。**刻意不进 SYNC_DOMAINS**——音量属设备相关
  // （桌面音箱 / 耳机 / 电视音量各不相同），跨设备同步只会把远端设备的音量静默搬过来。
  const volume = ref(0.7)
  const autoPlayNext = ref(true)
  const autoSkipIntroOutro = ref(false)
  /** 快速跳过秒数（播放器「▶ 90s」按钮跳过 OP 的秒数，动漫 OP 几乎都是 90s）。 */
  const quickSkipSeconds = ref(90)
  // 广告过滤 (feifei/ffzy/量子资源): 默认关闭。
  // 开启后 m3u8 ad-strip 会在播放前去掉注入广告段; 但 ffzy 资源在 strip 后 hls.js 跨
  // 边界拼接会偶发画面冻结 (用户报告 2026-08-24), 关闭时不 strip, 接受看广告。
  // 开关持久化 (pinia persist), 用户可独立控制。
  const adStripEnabled = ref(false)
  // 实验性:通用广告过滤 (批次 C, desktop 消费)。依赖 adStripEnabled 总开关;仅对
  // 非白名单域生效 (DISC 分组统计 + 主导性守卫, 严格过半才判定, Kazumi hls_ad_filter 式)
  // ——护栏外新广告域自动覆盖。默认关:通用层有残余误删风险, 灰度观察。
  const adStripGenericEnabled = ref(false)
  const skipHeadSeconds = ref(0)
  const skipEndSeconds = ref(0)
  const danmakuEnabled = ref(false)
  const danmakuApi = ref('')
  const danmakuUserId = ref('')
  // 弹幕治理（批次 B，desktop 消费，mobile 不读这些字段无副作用；与 danmakuApi 同级同策略）：
  // 屏蔽规则（文本子串/正则）+ 重复弹幕合并。合默认关——纯 additive，不默认改变存量用户弹幕展示。
  const danmakuShieldRules = ref<DanmakuShieldRule[]>([])
  const danmakuMergeEnabled = ref(false)
  /** 合并时间窗（秒）：窗内同文本（忽略全半角/空白标点/叠字差异）合并为「第一条 x N」 */
  const danmakuMergeWindowSeconds = ref(10)
  // 外挂字幕偏好（desktop 消费，mobile 不读这些字段无副作用；与 danmakuApi 同级同策略）
  const subtitleFontSize = ref(22) // px
  const subtitleDelayMs = ref(0) // 正值 = 字幕延后显示
  const subtitlePreferredLangs = ref<string[]>(['zh'])
  const opensubtitlesApiKey = ref('')
  const assrtToken = ref('')
  // 截图识片（批次 G，desktop 消费）：Google Cloud Vision WEB_DETECTION 的用户 key
  // （trace.moe 动画识别免 key 恒可用；此 key 只影响通用识图的可用性）
  const identifyVisionApiKey = ref('')
  // 一键去水印（desktop 消费）：siteId → 框选的水印区域列表（WatermarkRegion，归一化到
  // 实际画面）。显示层按 watermarkPatchMode 擦除（默认）/模糊遮盖，截图/GIF canvas 补丁
  // 同源同 mode；按站点记忆——水印是源站 branding（台标/二维码/横幅），同源位置稳定，跨集复用。
  const watermarkRegionsBySite = ref<Record<string, WatermarkRegion[]>>({})
  // 去水印处理方式（全局偏好，非按站点）：擦除（inpaint）默认，模糊（blur）兜底
  const watermarkPatchMode = ref<WatermarkPatchMode>('inpaint')

  return {
    defaultPlaybackRate,
    volume,
    autoPlayNext,
    autoSkipIntroOutro,
    quickSkipSeconds,
    adStripEnabled,
    adStripGenericEnabled,
    skipHeadSeconds,
    skipEndSeconds,
    danmakuEnabled,
    danmakuApi,
    danmakuUserId,
    danmakuShieldRules,
    danmakuMergeEnabled,
    danmakuMergeWindowSeconds,
    subtitleFontSize,
    subtitleDelayMs,
    subtitlePreferredLangs,
    opensubtitlesApiKey,
    assrtToken,
    identifyVisionApiKey,
    watermarkRegionsBySite,
    watermarkPatchMode,
  }
}, {
  persist: true,
})
