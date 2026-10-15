/**
 * 截图识片 UI 编排（批次 G）——usePlayerCapture 截图字节 → 多提供方识别 → 结果动作。
 * 逻辑唯一编排在此（AGENTS：新能力进 composable，勿回填 Player.vue）；面板模板只渲染。
 */
import { ref } from 'vue'
import { usePlayerStore } from '@zplayer/shared/video'
import { createTraceMoeProvider } from '@/identify/trace-moe'
import { createGoogleVisionProvider } from '@/identify/google-vision'
import { runFrameIdentify, type IdentifyResult } from '@/identify'

export interface IdentifyGroup {
  provider: string
  label: string
  error?: string
  results: IdentifyResult[]
}

export function useFrameIdentify() {
  const playerStore = usePlayerStore()
  const identifying = ref(false)
  const groups = ref<IdentifyGroup[]>([])
  const identifyError = ref('')

  async function identify(bytes: Uint8Array | null): Promise<void> {
    if (!bytes || identifying.value) return
    identifying.value = true
    identifyError.value = ''
    groups.value = []
    try {
      const providers = [
        createTraceMoeProvider(),
        createGoogleVisionProvider(() => playerStore.identifyVisionApiKey),
      ]
      groups.value = await runFrameIdentify(providers, bytes)
      if (groups.value.every(g => g.results.length === 0 && !g.error)) {
        identifyError.value = '没有识别结果——画面信息量不足或不在索引里'
      }
    }
    catch (e) {
      identifyError.value = (e as Error)?.message || String(e)
    }
    finally {
      identifying.value = false
    }
  }

  function reset(): void {
    groups.value = []
    identifyError.value = ''
  }

  return { identifying, groups, identifyError, identify, reset }
}

/** 识别标题 → 站内搜索（query 形态与搜索页约定一致） */
export function identifySearchQuery(title: string): string {
  return title.trim()
}
