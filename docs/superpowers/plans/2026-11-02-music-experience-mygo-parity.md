# 音乐播放体验对齐 mygo-cloudmusic（P0 批次）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 mygo-cloudmusic 调研（`docs/MYGO-CLOUDMUSIC-STUDY-2026-11.md`）中 6 项无需登录态的体验差距落进 zplayer：VIP 试听拦截、eapi 伪装完整化 + device ID、音量均衡（gain/peak）、暂停/续播淡入淡出、逐字歌词（YRC）、搜索建议。

**Architecture:** 全部改动收敛在「shared 音乐层扩展 + 三端（mobile/desktop/tv）播放接线」。取流扩展走 `IMusicAdapter` 可选方法 `getStreamInfo`（不改 9 个 adapter 的现有 `getStreamUrl` 签名）；音量三因子（用户音量² × 均衡增益 × 淡入淡出电平）由 shared 的 `createVolumeController` 统一合成后下发各端引擎；逐字歌词是 `LyricData` 增量字段 + 纯函数解析层，UI 端渲染降级兼容行级。

**Tech Stack:** Vue 3 + Pinia（persist）/ uni-app 条件编译 / crypto-js（已有 eapi 加密）/ Vitest（node 环境）。

**Out of scope（另有计划）:** 已播缓存（Plan B）、扫码登录 + 私人 FM（Plan C）、播客转写、律动频谱。

**约定（沿用项目既有实践）:**
- 测试跑法：`pnpm --filter @zplayer/shared exec vitest run <路径>`（node 环境，无 jsdom/localStorage）。
- commit 信息用中文；`feat(music)` / `fix(music)` scope；**改完不自动 commit 时留到 Task 13 一起提**（用户审核习惯）。
- 实现期间不跑全局 type-check（既有约定），收尾 Task 13 统一跑。
- shared 层**不得** import `uni`（跨端约束）；端能力差异全部收在各端 app 内接线。

---

### Task 1: VIP 试听拦截 — `pickNeteaseStream` 纯函数

**Files:**
- Modify: `packages/shared/src/music/adapters/netease.ts`（`getEAPIDownloadUrl` 返回处 + 文件顶部类型区）
- Test: `packages/shared/src/music/__tests__/netease-stream.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

新建 `packages/shared/src/music/__tests__/netease-stream.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { pickNeteaseStream } from '../adapters/netease'

describe('pickNeteaseStream', () => {
  it('正常流：透传 url 并强制 https', () => {
    const s = pickNeteaseStream({
      url: 'http://m804.music.126.net/x.mp3',
      gain: -6.2,
      peak: 0.89,
      level: 'lossless',
      type: 'FLAC',
      size: 28_870_000,
    })
    expect(s).not.toBeNull()
    expect(s!.url.startsWith('https://')).toBe(true)
    expect(s!.gain).toBe(-6.2)
    expect(s!.peak).toBe(0.89)
    expect(s!.level).toBe('lossless')
    expect(s!.type).toBe('flac')
    expect(s!.size).toBe(28_870_000)
  })

  it('freeTrialInfo 非 null（VIP 试听片段）判不可播', () => {
    expect(pickNeteaseStream({ url: 'https://x/a.mp3', freeTrialInfo: { start: 0, end: 30000 } })).toBeNull()
  })

  it('freeTrialInfo 为 null 正常可播', () => {
    expect(pickNeteaseStream({ url: 'https://x/a.mp3', freeTrialInfo: null })).not.toBeNull()
  })

  it('无 URL / 空响应判不可播', () => {
    expect(pickNeteaseStream({ url: '', freeTrialInfo: null })).toBeNull()
    expect(pickNeteaseStream(undefined)).toBeNull()
  })

  it('gain/peak 缺省为 undefined（音量均衡回退感知音量）', () => {
    const s = pickNeteaseStream({ url: 'https://x/a.mp3' })
    expect(s!.gain).toBeUndefined()
    expect(s!.peak).toBeUndefined()
    expect(s!.level).toBeUndefined()
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music/__tests__/netease-stream.test.ts
```

预期：FAIL，`pickNeteaseStream is not a function`（未导出）。

- [ ] **Step 3: 实现**

`packages/shared/src/music/adapters/netease.ts` 顶部 import 区之后（`randomIP` 函数下方）加：

```ts
/** eapi song/enhance/player/url/v1 响应 data[0] 的可播子集 */
export interface NeteaseStreamItem {
  url: string
  /** ReplayGain 风格响度修正（dB），正数=偏安静需放大；音量均衡消费 */
  gain?: number
  /** 峰值（0~1 满刻度），均衡增益上限用（防削波） */
  peak?: number
  /** 服务端实际下发音质档（可能低于请求档） */
  level?: string
  type?: string
  size?: number
}

/**
 * eapi 取流响应单项 → 可播流信息；不可播返回 null。
 * 不可播 = 无 URL，或 freeTrialInfo 非 null（无 VIP 会话时网易对 VIP 歌下发
 * 30s 试听地址——绝不能当正常歌播，否则跨源兜底误判成功、用户听 30s 断）。
 * http:// 强制 https://（ATS/cleartext，见 CLAUDE.md 排查经验）。
 */
export function pickNeteaseStream(item: any): NeteaseStreamItem | null {
  if (!item || typeof item.url !== 'string' || !item.url)
    return null
  if (item.freeTrialInfo != null)
    return null
  return {
    url: item.url.replace(/^http:\/\//, 'https://'),
    gain: typeof item.gain === 'number' ? item.gain : undefined,
    peak: typeof item.peak === 'number' ? item.peak : undefined,
    level: typeof item.level === 'string' && item.level ? item.level : undefined,
    type: typeof item.type === 'string' ? item.type.toLowerCase() : undefined,
    size: typeof item.size === 'number' ? item.size : undefined,
  }
}
```

`getEAPIDownloadUrl`（约 :207）返回行改用判定函数：

```ts
    const data = await this.postRequest<any>(DOWNLOAD_EAPI, body, this.buildHeaders())
    return pickNeteaseStream(data?.data?.[0])?.url || null
```

（原来的 `return data?.data?.[0]?.url || null` 删除。）

- [ ] **Step 4: 跑测试确认通过**

同 Step 2 命令。预期：5 passed。

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/music/adapters/netease.ts packages/shared/src/music/__tests__/netease-stream.test.ts
git commit -m "fix(music): 网易 eapi 取流拦截 VIP 试听片段——freeTrialInfo 非 null 判不可播，交由 weapi 降级/跨源兜底"
```

---

### Task 2: eapi 伪装完整化 + device ID 持久化

**Files:**
- Create: `packages/shared/src/music/stores/netease-device.ts`
- Modify: `packages/shared/src/music/adapters/netease.ts`（新增 `buildEapiHeader`，替换硬编码 headerJson）
- Modify: `packages/shared/src/music/index.ts`（导出新 store）
- Test: `packages/shared/src/music/__tests__/netease-device.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

新建 `packages/shared/src/music/__tests__/netease-device.test.ts`：

```ts
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useNeteaseDeviceStore } from '../stores/netease-device'

beforeEach(() => setActivePinia(createPinia()))

describe('useNeteaseDeviceStore', () => {
  it('首次 ensure 生成 52 位大写 hex', () => {
    const s = useNeteaseDeviceStore()
    const id = s.ensure()
    expect(id).toMatch(/^[0-9A-F]{52}$/)
    expect(s.deviceId).toBe(id)
  })

  it('会话内二次 ensure 返回相同值（稳定）', () => {
    const s = useNeteaseDeviceStore()
    expect(s.ensure()).toBe(s.ensure())
  })

  it('已有持久化值时 ensure 沿用不重生成', () => {
    const s = useNeteaseDeviceStore()
    const fixed = `A${'0'.repeat(51)}`
    s.deviceId = fixed
    expect(s.ensure()).toBe(fixed)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music/__tests__/netease-device.test.ts
```

预期：FAIL，模块不存在。

- [ ] **Step 3: 实现 store**

新建 `packages/shared/src/music/stores/netease-device.ts`：

```ts
import { defineStore } from 'pinia'
import { ref } from 'vue'

/**
 * 网易云 eapi 设备标识：首用生成 52 位大写 hex 并持久化，跨会话稳定复用。
 *
 * 参考 mygo-cloudmusic eapi.go device()：网易信任「见过的设备」，每次请求换
 * 随机 deviceId 会落风控池；固定 deviceId 是 eapi 长期稳定性的前提。
 * 它不是机密（mygo 也不进 keychain），与登录态 MUSIC_U（后续 Plan C）分开存。
 */
const HEX_CHARS = '0123456789ABCDEF'

function randomDeviceId(): string {
  let id = ''
  for (let i = 0; i < 52; i++)
    id += HEX_CHARS[Math.floor(Math.random() * 16)]
  return id
}

export const useNeteaseDeviceStore = defineStore('netease-device', () => {
  const deviceId = ref('')

  /** 取设备 ID：persist 恢复为空（首装/清数据）时生成一次；赋值即触发 persist 落盘 */
  function ensure(): string {
    if (!deviceId.value)
      deviceId.value = randomDeviceId()
    return deviceId.value
  }

  return { deviceId, ensure }
}, {
  persist: true,
})
```

`packages/shared/src/music/index.ts` 导出区加：

```ts
export * from './stores/netease-device'
```

- [ ] **Step 4: 跑测试确认通过**

同 Step 2。预期：3 passed。

- [ ] **Step 5: eapi header 完整化**

`netease.ts`：import 区加 `import { useNeteaseDeviceStore } from '../stores/netease-device'`（同包相对导入，不绕 barrel）。

类内新增方法（放在 `buildHeaders` 旁）：

```ts
  /**
   * eapi 请求 header（伪装 PC 客户端）。字段对齐 mygo-cloudmusic eapi.go eapiPost：
   * appver/osver/versioncode/channel/resolution 齐全 + deviceId 跨会话稳定。
   * 旧实现把 header 序列化成字符串再嵌入 payload，被外层 JSON.stringify 二次
   * 转义（header: "{\"os\"...}"），服务端大概率当缺省处理——本方法传对象修正。
   */
  private buildEapiHeader(): Record<string, string> {
    return {
      os: 'pc',
      appver: '3.1.17.204416',
      osver: 'Microsoft-Windows-10-Professional-build-19045-64bit',
      channel: 'netease',
      deviceId: useNeteaseDeviceStore().ensure(),
      versioncode: '140',
      mobilename: '',
      buildver: String(Math.floor(Date.now() / 1000)),
      resolution: '1920x1080',
      requestId: `${Date.now()}_${String(Date.now() % 10000).padStart(4, '0')}`,
      __csrf: '',
    }
  }
```

`getEAPIDownloadUrl` 里删除 `const headerJson = '...'` 行，payload 的 `header: headerJson` 改为 `header: this.buildEapiHeader()`：

```ts
    const payload = JSON.stringify({
      ids: [Number.parseInt(songId, 10)],
      level: quality,
      encodeType: 'flac',
      header: this.buildEapiHeader(),
    })
```

再全局搜一遍 `grep -n "encryptEApi(" packages/shared/src/music/adapters/netease.ts`，所有 eapi 调用点（如后续 Task 7 的 lyric/v1 之前的存量调用）payload 一律带 `header: this.buildEapiHeader()`。

- [ ] **Step 6: 全量 music 测试回归**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music
```

预期：全部通过（新 8 用例 + 存量）。

- [ ] **Step 7: H5 dev 冒烟（eapi 行为变化早验证）**

header 从「双重序列化的坏 header」改成「完整对象」是**行为变化**——单测 mock 验不了真服务器对它的反应，拖到 Task 13 才发现就晚了。起 dev 播一首网易歌：

```bash
pnpm dev
# H5 打开音乐页 → 搜一首网易热门歌 → 播放
```

验收：能出流起播（eapi 路径生效）；console 无 `[music] audio error`。若 eapi 反而失效（服务器对新 header 风控），回落验证：weapi 降级链应兜住播放，此时**停止后续依赖 eapi 的任务（T3/T7 的 eapi 分支）并复盘 header 字段**，不要硬推进。

- [ ] **Step 8: Commit**

```bash
git add packages/shared/src/music
git commit -m "feat(music): eapi 伪装完整化——PC 客户端字段补齐 + deviceId 持久化复用，修正 header 双重序列化"
```

---

### Task 3: `getStreamInfo` 扩展接口（netease 首个实现）

**Files:**
- Modify: `packages/shared/src/music/adapters/types.ts`（`MusicStreamInfo` 类型 + `IMusicAdapter` 可选方法）
- Modify: `packages/shared/src/music/adapters/netease.ts`（`getEAPIDownloadUrl` → `fetchEapiStreamItem`、`getWeApiDownloadUrl` → `fetchWeapiStreamItem`，删除本地 `NeteaseStreamItem`，实现 `getStreamInfo`，`getStreamUrl` 收敛为薄封装）
- Test: `packages/shared/src/music/__tests__/netease-stream.test.ts`（扩展）

- [ ] **Step 1: 写失败测试**

`netease-stream.test.ts` 追加（文件头部 import 改为同时引入 adapter 与 mock `@zplayer/shared/core` 的 `useHttpClient`；**注意**：本文件顶部加 vi.mock，参照 `__tests__/music.test.ts` 已有的 mock 手法——若其 mock 结构不同，以能命中 `netease.ts` 的 `useHttpClient().request` 为准）：

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

// vi.mock 工厂被提升到 import 之前执行，引用外部变量必须走 vi.hoisted
const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@zplayer/shared/core', () => ({
  useHttpClient: () => ({ request: requestMock }),
}))

import { NeteaseAdapter, pickNeteaseStream } from '../adapters/netease'

// eapi 响应开关（用例内改写）
let eapiItem: any = null

beforeEach(() => {
  // getStreamInfo → buildEapiHeader → useNeteaseDeviceStore()：必须先激活 pinia
  setActivePinia(createPinia())
  eapiItem = null
  requestMock.mockReset()
  requestMock.mockImplementation(async (opts: any) => {
    if (opts.url.includes('/eapi/')) {
      if (eapiItem instanceof Error)
        throw eapiItem
      return { statusCode: 200, data: { data: [eapiItem] } }
    }
    // weapi 端点：固定可区分 url（br 在加密 params 内无法从 body 提取，不伪装）
    return { statusCode: 200, data: { data: [{ url: 'https://weapi/fallback.mp3' }] } }
  })
})
```

> 若 `NeteaseAdapter` 当前未导出（`netease.ts` 只导出类的话已是 `export class NeteaseAdapter`，可直接 import；factory 才是注册中心，类导出与「不直接 export 各 adapter class」的 barrel 约定不冲突——测试从相对路径 import，不走 barrel）。

追加用例：

```ts
describe('NeteaseAdapter.getStreamInfo', () => {
  const adapter = new NeteaseAdapter()

  it('eapi 命中：返回 url + gain/peak/level', async () => {
    eapiItem = { url: 'https://a/x.flac', gain: -7.13, peak: 0.51, level: 'lossless', freeTrialInfo: null }
    const info = await adapter.getStreamInfo('299单曲id', 'high')
    expect(info).toEqual({
      url: 'https://a/x.flac',
      gain: -7.13,
      peak: 0.51,
      level: 'lossless',
      type: undefined,
      size: undefined,
    })
  })

  it('eapi 返回试听片段 → 回落 weapi 降级链（无 gain）', async () => {
    eapiItem = { url: 'https://trial/x.mp3', freeTrialInfo: { start: 0, end: 30000 } }
    const info = await adapter.getStreamInfo('1', 'standard')
    expect(info!.url.startsWith('https://weapi/')).toBe(true)
    expect(info!.gain).toBeUndefined()
  })

  it('eapi 网络异常 → weapi 降级链兜底', async () => {
    eapiItem = new Error('HTTP 500')
    const info = await adapter.getStreamInfo('1', 'standard')
    expect(info!.url.startsWith('https://weapi/')).toBe(true)
  })

  it('全链失败返回 null；getStreamUrl 对应 throw', async () => {
    eapiItem = new Error('HTTP 500')
    requestMock.mockImplementation(async () => ({ statusCode: 200, data: { data: [{ url: '' }] } }))
    await expect(adapter.getStreamInfo('1', 'standard')).resolves.toBeNull()
    await expect(adapter.getStreamUrl('1', 'standard')).rejects.toThrow('无法获取播放地址')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music/__tests__/netease-stream.test.ts
```

预期：新用例 FAIL（`adapter.getStreamInfo is not a function`），Task 1 用例仍 PASS。

- [ ] **Step 3: 类型定义**

`packages/shared/src/music/adapters/types.ts`（`LyricData` 附近）加：

```ts
/** 取流扩展信息：url 之外的流元数据，仅部分源（当前 netease）能提供 */
export interface MusicStreamInfo {
  url: string
  /** ReplayGain 风格响度修正（dB）。正数=该歌偏安静需要放大 */
  gain?: number
  /** 峰值（0~1 满刻度），用于给均衡增益设上限防削波 */
  peak?: number
  /** 服务端实际下发音质档（如 lossless；可能低于请求档） */
  level?: string
  /** 容器格式（mp3/flac…），诊断用 */
  type?: string
  /** 文件字节数，诊断用 */
  size?: number
}
```

> **字段必须与 `pickNeteaseStream` 的返回形状完全一致**（含 `type` / `size`）——测试里 `expect(info).toEqual({ url, gain, peak, level, type: undefined, size: undefined })` 是 6 键全等断言，少声明一个字段就会因多出 key 而误判。

同时把 `netease.ts` 里本地定义的 `NeteaseStreamItem`（当前 `netease.ts:88`）**删掉**，改为从 `./types` import `MusicStreamInfo`，`pickNeteaseStream` 的返回类型写成 `MusicStreamInfo | null`——两个接口字段完全重复，不维护两份。`NeteaseStreamItem` 全仓只有 `netease.ts` 自己用（已 grep 确认），删除无外部影响。

`IMusicAdapter` 接口（`getStreamUrl` 声明之后）加可选方法：

```ts
  /** 可选扩展：带流元数据（gain/peak/level）取流。未实现的源由调用方回落 getStreamUrl */
  getStreamInfo?(songId: string, quality?: MusicQuality): Promise<MusicStreamInfo | null>
```

- [ ] **Step 4: netease 实现**

`netease.ts`（**起点是 T1/T2 提交后的现状**：`getEAPIDownloadUrl`（`:273`）与 `getWeApiDownloadUrl`（`:263`）都已经内部调 `pickNeteaseStream(...)?.url` 做了试听拦截 + https 强转）：

1. import 加 `import type { MusicStreamInfo } from './types'`（并入现有 type import 行），并删除本地 `NeteaseStreamItem` 接口，`pickNeteaseStream` 返回类型改为 `MusicStreamInfo | null`。
2. 把 `getEAPIDownloadUrl` **替换**为 `fetchEapiStreamItem`，把 `getWeApiDownloadUrl` **替换**为 `fetchWeapiStreamItem` —— 两者都从「返回 `string | null`」改成「返回 `MusicStreamInfo | null`」，即**保留各自的 `pickNeteaseStream` 调用**（试听拦截这一道闸只能有一处，不能上移到循环外）：
3. 新增 `getStreamInfo`，按 eapi → weapi 降级链串起来：

```ts
  /** eapi 取流项；失败返回 null（试听拦截/https 强转由 pickNeteaseStream 统一判定） */
  private async fetchEapiStreamItem(songId: string, level: string): Promise<MusicStreamInfo | null> {
    const payload = JSON.stringify({
      ids: [Number.parseInt(songId, 10)],
      level,
      encodeType: 'flac',
      header: this.buildEapiHeader(),
    })
    const eparams = encryptEApi(DOWNLOAD_EAPI, payload)
    const body = `params=${encodeURIComponent(eparams)}`
    try {
      const data = await this.postRequest<any>(DOWNLOAD_EAPI, body, this.buildHeaders())
      return pickNeteaseStream(data?.data?.[0])
    }
    catch {
      return null
    }
  }

  /** weapi 取流项（配置了 br）；失败抛错由调用方 catch 继续试下一档 */
  private async fetchWeapiStreamItem(songId: string, br: number): Promise<MusicStreamInfo | null> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({ ids: [songId], br }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    const data = await this.postRequest<any>(DOWNLOAD_WEAPI, body, this.buildHeaders())
    return pickNeteaseStream(data?.data?.[0])
  }

  /** 带元数据取流：eapi（含 gain/peak）→ weapi 降级链 → null */
  async getStreamInfo(songId: string, quality: MusicQuality = 'standard'): Promise<MusicStreamInfo | null> {
    const eapi = await this.fetchEapiStreamItem(songId, NeteaseAdapter.QUALITY_LEVEL[quality])
    if (eapi)
      return eapi
    for (const br of NeteaseAdapter.QUALITY_BITRATE[quality]) {
      try {
        const weapi = await this.fetchWeapiStreamItem(songId, br)
        if (weapi)
          return weapi
      }
      catch {}
    }
    return null
  }
```

> 注意 `getWeApiDownloadUrl` 里原有的两段注释（试听片段为什么拦、http 为什么强转）要**一起搬到 `pickNeteaseStream` 的调用点/定义处**，别在重构中丢掉——它们是 T1 那次修复的现场笔记。

4. `getStreamUrl` 替换为薄封装（保持 throw 语义，`useMusic.ts` 等调用方的 catch 分支不变）：

```ts
  async getStreamUrl(songId: string, quality: MusicQuality = 'standard'): Promise<string> {
    const info = await this.getStreamInfo(songId, quality)
    if (info?.url)
      return info.url
    throw new Error('无法获取播放地址')
  }
```

- [ ] **Step 5: 跑测试确认通过 + 回归**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music
```

预期：全部通过（`MusicFreeAdapter` 等存量消费 `getStreamUrl` 的行为未变）。

- [ ] **Step 6: Commit**

```bash
git add packages/shared/src/music
git commit -m "feat(music): IMusicAdapter 可选 getStreamInfo 扩展——netease 实现透传 gain/peak 音量均衡元数据"
```

---

### Task 4: shared 音量工具（均衡增益 + 三因子音量合成器）

**Files:**
- Create: `packages/shared/src/music/gain.ts`
- Create: `packages/shared/src/music/volume-controller.ts`
- Modify: `packages/shared/src/music/index.ts`（导出）
- Test: `packages/shared/src/music/__tests__/gain.test.ts`（新建，含 controller 用例）

- [ ] **Step 1: 写失败测试**

新建 `packages/shared/src/music/__tests__/gain.test.ts`：

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizedVolume, perceivedVolume } from '../gain'
import { createVolumeController } from '../volume-controller'

describe('perceivedVolume', () => {
  it('平方曲线 + 夹取 [0,1]', () => {
    expect(perceivedVolume(0.5)).toBeCloseTo(0.25, 5)
    expect(perceivedVolume(0)).toBe(0)
    expect(perceivedVolume(1)).toBe(1)
    expect(perceivedVolume(2)).toBe(1)
    expect(perceivedVolume(-1)).toBe(0)
  })
})

describe('normalizedVolume', () => {
  it('gain 缺省 → 纯感知音量（不放大）', () => {
    expect(normalizedVolume(0.5)).toBeCloseTo(0.25, 5)
    expect(normalizedVolume(0.5, undefined, 0.9)).toBeCloseTo(0.25, 5)
  })

  it('gain=0 且 peak 无效 → 视为未知数据，不放大', () => {
    expect(normalizedVolume(0.5, 0, 0)).toBeCloseTo(0.25, 5)
    expect(normalizedVolume(0.5, 0, undefined)).toBeCloseTo(0.25, 5)
  })

  it('负 gain（偏响歌）衰减：+4dB preamp 后仍 <1', () => {
    // ReplayGain 语义：gain = 把该歌拉齐到基准所需的修正量。负 = 这首歌偏响需压低。
    // k = 10^((-7.13+4)/20) ≈ 0.6965；0.25 × 0.6965 ≈ 0.1741（衰减，不是放大）
    const v = normalizedVolume(0.5, -7.13, 0)
    expect(v).toBeCloseTo(0.25 * Math.pow(10, (-7.13 + 4) / 20), 5)
    expect(v).toBeLessThan(0.25)
  })

  it('正 gain 放大但受 1/peak 上限约束（防削波）', () => {
    // 10^((6+4)/20)=3.16 会被 1/0.5=2 封顶
    const v = normalizedVolume(1, 6, 0.5)
    expect(v).toBeCloseTo(Math.min(1, 1 * 2), 5)
  })

  it('合成结果永不超 1', () => {
    expect(normalizedVolume(1, 12, 0.1)).toBe(1)
  })
})

describe('createVolumeController', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('三因子相乘：user² × 均衡增益 × fade 电平', () => {
    const applied: number[] = []
    const ctl = createVolumeController(v => applied.push(v))
    ctl.setUser(0.5)             // 0.25
    ctl.setTrackGain(2.02, 0.5)  // k = min(10^((2.02+4)/20), 1/0.5) = min(2, 2) = 2 → 0.5
    ctl.setNormalize(true)
    ctl.fadeTo(0.5, 0)           // ×0.5 → 0.25（duration 0 立即生效）
    expect(applied.at(-1)).toBeCloseTo(0.25, 5)
  })

  it('normalize 关闭时 trackGain 不参与合成', () => {
    const applied: number[] = []
    const ctl = createVolumeController(v => applied.push(v))
    ctl.setUser(0.5)
    ctl.setTrackGain(20, 0.01)
    ctl.setNormalize(false)
    expect(applied.at(-1)).toBeCloseTo(0.25, 5)
  })

  it('fadeTo 渐变到目标并回调 done（cos easing）', () => {
    const applied: number[] = []
    const done = vi.fn()
    const ctl = createVolumeController(v => applied.push(v))
    ctl.fadeTo(0, 180, done)
    vi.advanceTimersByTime(180)
    expect(done).toHaveBeenCalled()
    expect(applied.at(-1)).toBe(0)
    ctl.dispose()
  })

  it('fade 中途新 fade 超越：旧 done 不触发、新目标生效', () => {
    const doneOld = vi.fn()
    const applied: number[] = []
    const ctl = createVolumeController(v => applied.push(v))
    ctl.fadeTo(0, 200, doneOld)
    vi.advanceTimersByTime(100)
    ctl.fadeTo(1, 100)
    vi.advanceTimersByTime(100)
    expect(doneOld).not.toHaveBeenCalled()
    expect(applied.at(-1)).toBe(1)
    ctl.dispose()
  })

  it('cancelFade 停在当前电平且不再回调', () => {
    const done = vi.fn()
    const ctl = createVolumeController(() => {})
    ctl.fadeTo(0, 200, done)
    vi.advanceTimersByTime(100)
    const mid = ctl.currentVolume()
    ctl.cancelFade()
    vi.advanceTimersByTime(500)
    expect(done).not.toHaveBeenCalled()
    expect(ctl.currentVolume()).toBe(mid)
  })

  it('applyNow 重放当前合成值（引擎重建后）', () => {
    const applied: number[] = []
    const ctl = createVolumeController(v => applied.push(v))
    ctl.setUser(0.8)
    applied.length = 0
    ctl.applyNow()
    expect(applied).toHaveLength(1)
    expect(applied[0]).toBeCloseTo(0.64, 5)
  })

  it('fade 进行中 dispose：立即停 tick 且不再 emit/done', () => {
    const applied: number[] = []
    const done = vi.fn()
    const ctl = createVolumeController(v => applied.push(v))
    ctl.fadeTo(0, 200, done)
    vi.advanceTimersByTime(100)
    const countAtDispose = applied.length
    ctl.dispose()
    vi.advanceTimersByTime(500)
    expect(applied.length).toBe(countAtDispose) // dispose 后零写入
    expect(done).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music/__tests__/gain.test.ts
```

预期：FAIL，模块不存在。

- [ ] **Step 3: 实现 gain.ts**

新建 `packages/shared/src/music/gain.ts`：

```ts
/**
 * 音量均衡增益计算。数据来源：网易 eapi song/enhance/player/url/v1 的
 * gain(dB)/peak(0~1)（ReplayGain 风格）；算法对齐 mygo-cloudmusic
 * player.go normGain / applyGain。
 */

/** 均衡 preamp（dB）：网易归一基准偏安静，整体抬升听感（mygo normPreamp=4） */
export const NORMALIZE_PREAMP_DB = 4

/** 感知音量曲线：用户音量按平方施加（等响度近似） */
export function perceivedVolume(v: number): number {
  const c = Math.min(1, Math.max(0, v))
  return c * c
}

/**
 * 合成最终音量（0~1）：userVolume² × 均衡增益。
 * gain/peak 缺省、或 gain=0 且 peak 无效（≤0/缺省）时视为无数据，回退感知音量。
 * 均衡增益 = min(10^((gain+preamp)/20), 1/peak)，peak>0 时启用防削波上限。
 */
export function normalizedVolume(userVolume: number, gain?: number, peak?: number): number {
  const base = perceivedVolume(userVolume)
  const known = typeof gain === 'number' && Number.isFinite(gain)
    && !(gain === 0 && !(typeof peak === 'number' && peak > 0))
  if (!known)
    return base
  let k = Math.pow(10, (gain + NORMALIZE_PREAMP_DB) / 20)
  if (typeof peak === 'number' && peak > 0)
    k = Math.min(k, 1 / peak)
  return Math.min(1, base * k)
}
```

- [ ] **Step 4: 实现 volume-controller.ts**

新建 `packages/shared/src/music/volume-controller.ts`：

```ts
import { normalizedVolume } from './gain'

/**
 * 三因子音量合成器：最终音量 = user² ×（可选均衡增益）× fade 电平。
 * 各端引擎接线时只提供 apply 回调（写 audio.volume），因子变化/渐变由本控制器
 * 统一驱动——对齐 mygo-cloudmusic fader 的「音量与增益相乘 + 渐变电平」结构，
 * 但 tick 用 setInterval(16ms)（uni APP 逻辑层无 requestAnimationFrame）。
 */
export interface VolumeController {
  /** 用户音量 0~1（感知平方在内部施加） */
  setUser(v: number): void
  /** 当前曲目均衡数据（netease gain/peak）；切歌/换源时重设 */
  setTrackGain(gain?: number, peak?: number): void
  /** 音量均衡开关（默认关，保守起见不改变现有响度习惯） */
  setNormalize(on: boolean): void
  /** fade 电平渐变（0=静音 1=全开）；durationMs=0 立即生效 */
  fadeTo(level: number, durationMs: number, done?: () => void): void
  /** 中止渐变，停在当前电平 */
  cancelFade(): void
  /** 当前合成值（0~1，测试/诊断用） */
  currentVolume(): number
  /** 重放当前合成值（引擎重建后恢复音量） */
  applyNow(): void
  dispose(): void
}

export function createVolumeController(apply: (v: number) => void): VolumeController {
  let user = 1
  let gain: number | undefined
  let peak: number | undefined
  let normalize = false
  let fadeLevel = 1
  let timer: ReturnType<typeof setInterval> | null = null
  let gen = 0

  function combined(): number {
    const base = normalize
      ? normalizedVolume(user, gain, peak)
      : user * user
    return Math.min(1, base * fadeLevel)
  }
  function emit() {
    apply(combined())
  }

  return {
    setUser(v) {
      user = Math.min(1, Math.max(0, v))
      emit()
    },
    setTrackGain(g, p) {
      gain = g
      peak = p
      emit()
    },
    setNormalize(on) {
      normalize = on
      emit()
    },
    fadeTo(level, durationMs, done) {
      gen++
      const myGen = gen
      const target = Math.min(1, Math.max(0, level))
      const from = fadeLevel
      if (durationMs <= 0 || Math.abs(target - from) < 0.001) {
        fadeLevel = target
        emit()
        done?.()
        return
      }
      if (timer)
        clearInterval(timer)
      const start = Date.now()
      timer = setInterval(() => {
        if (myGen !== gen) {
          if (timer) {
            clearInterval(timer)
            timer = null
          }
          return
        }
        const t = Math.min(1, (Date.now() - start) / durationMs)
        // cos ease-in-out（对齐 mygo fader.level）
        fadeLevel = from + (target - from) * (0.5 - 0.5 * Math.cos(Math.PI * t))
        emit()
        if (t >= 1) {
          if (timer) {
            clearInterval(timer)
            timer = null
          }
          done?.()
        }
      }, 16)
    },
    cancelFade() {
      gen++
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    },
    currentVolume() {
      return combined()
    },
    applyNow() {
      emit()
    },
    dispose() {
      gen++
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    },
  }
}
```

- [ ] **Step 5: barrel 导出 + 跑测试**

`packages/shared/src/music/index.ts` 加：

```ts
export * from './gain'
export * from './volume-controller'
```

```bash
pnpm --filter @zplayer/shared exec vitest run src/music/__tests__/gain.test.ts
```

预期：全部通过。

- [ ] **Step 6: Commit**

```bash
git add packages/shared/src/music
git commit -m "feat(music): 音量均衡增益计算 + 三因子音量合成器（user²×均衡×fade）"
```

---

### Task 5: music store 均衡开关 + 三端取流/音量接线

**Files:**
- Modify: `packages/shared/src/music/stores/music.ts`（`normalizeVolume` 状态 + persist）
- Modify: `apps/mobile/src/composables/useMusic.ts`（getStreamInfo 消费 + 控制器接线）
- Modify: `apps/desktop/src/composables/useMusicPlayer.ts`（同上，替换现有 setVolume 直连管线）
- Modify: `apps/desktop/src/components/music/MusicPlayer.vue`（音质选单区加均衡开关）
- Modify: `apps/tv/src/composables/useMusicPlayer.ts`（同 mobile 模式）

- [ ] **Step 1: store 加开关**

`packages/shared/src/music/stores/music.ts`：状态区（`preferredQuality` 旁）加：

```ts
  /** 音量均衡（netease gain/peak 响度归一）。默认关——不改变现有用户响度习惯 */
  const normalizeVolume = ref(false)
```

action 区加：

```ts
  function setNormalizeVolume(on: boolean) {
    normalizeVolume.value = on
  }
```

return 对象加 `normalizeVolume, setNormalizeVolume`；persist `paths` 数组加 `'normalizeVolume'`。

- [ ] **Step 2: mobile 接线（useMusic.ts）**

`apps/mobile/src/composables/useMusic.ts` 顶部 import 加：

```ts
import { createVolumeController, type VolumeController } from '@zplayer/shared/music'
```

模块级状态区（`let innerAudio` 附近）加：

```ts
/** 音量三因子合成器（user 恒 1——mobile 页内无音量条，走系统音量；服务均衡 + 淡入淡出） */
let volumeCtl: VolumeController | null = null
/** 音量写入是否可用：个别 APP webview 不支持 InnerAudioContext.volume，首次失败后跳过 */
let volumeWorks = true

function ensureVolumeCtl(): VolumeController {
  if (!volumeCtl) {
    volumeCtl = createVolumeController((v) => {
      if (!innerAudio || !volumeWorks) return
      try {
        innerAudio.volume = v
      }
      catch {
        volumeWorks = false // 不支持则静默放弃（淡入淡出退化为直切，不破坏播放）
      }
    })
  }
  return volumeCtl
}
```

`loadAndPlay` 第 1 步「原源取播放地址」改为特性检测 `getStreamInfo`（gain/peak 顺手喂给控制器）：

```ts
    const adapter = getMusicAdapter(song.source)
    if (adapter) {
      try {
        if (adapter.getStreamInfo) {
          const info = await adapter.getStreamInfo(song.id, store.preferredQuality)
          if (requestId !== playbackRequestSeq) return false
          if (info?.url) {
            streamUrl = info.url
            ensureVolumeCtl().setTrackGain(info.gain, info.peak)
          }
        }
        else {
          const url = await adapter.getStreamUrl(song.id, store.preferredQuality)
          if (requestId !== playbackRequestSeq) return false
          if (url) streamUrl = url
        }
      }
      catch {
        if (requestId !== playbackRequestSeq) return false
      }
    }
```

（跨源兜底命中后同步曲目增益：`ensureVolumeCtl().setTrackGain(fallback.gainInfo?.gain, fallback.gainInfo?.peak)`，加在第 2 步 `fallback` 命中分支内 `lyricSong = fallback.song` 之后——兜底源带元数据时透传（Step 6），不带时自然传 undefined 重置。）

`loadAndPlay` 起播段（`audio.src = proxied` 之前）加控制器初始化（新曲目从头淡入留给 Task 6，本任务先恢复静态音量）：

```ts
  const ctl = ensureVolumeCtl()
  ctl.setNormalize(store.normalizeVolume)
  ctl.cancelFade()
  ctl.applyNow()
```

`destroyAudio()` 函数体末尾（`innerAudio = null` 之后）加：

```ts
  if (volumeCtl) {
    volumeCtl.dispose()
    volumeCtl = null
  }
```

（控制器生命周期跟音频实例走；下次 ensureVolumeCtl 重建后 `setTrackGain` 已在取流时喂过、normalize 在起播时同步。）

`useMusic()` 返回对象加一个供设置 UI/后续用的入口：

```ts
  function setNormalizeVolume(on: boolean) {
    musicStore.setNormalizeVolume(on)
    ensureVolumeCtl().setNormalize(on)
  }
```

并把 `setNormalizeVolume` 加进 return 列表。

- [ ] **Step 3: desktop 接线（useMusicPlayer.ts）**

`apps/desktop/src/composables/useMusicPlayer.ts`：

1. import 加 `createVolumeController, type VolumeController`（from `'@zplayer/shared/music'`）。
2. `createPlayer()` 内（`const engine = useAudioEngine(...)` 之后）建控制器。**关键：`engine.setVolume` 会同步更新 `engine.volume` ref**（`packages/app-core/src/composables/useAudioEngine.ts:109-111`），所以反向 watch 必须用 `lastApplied` 守卫区分「自己 apply 的合成值」与「外部改动」（键盘音量快捷键 `useMusicShortcuts` 走 `engine.setVolume`），否则反向 watch 把合成值当用户音量回写 → 塌缩死循环：

```ts
  // 音量合成器：user² × 均衡 × fade，apply 写引擎。lastApplied 守卫防反向回写死循环
  let lastAppliedVolume = -1
  const volumeCtl = createVolumeController((v) => {
    lastAppliedVolume = v
    engine.setVolume(v)
  })
  volumeCtl.setUser(musicStore.volume)
  watch(() => musicStore.volume, v => volumeCtl.setUser(v))
  watch(() => engine.volume.value, (v) => {
    // 只回写「非自己 apply 的值」：键盘快捷键等外部音量改动 → 同步进 store；
    // 自己 apply 的合成值（== lastAppliedVolume）跳过
    if (Math.abs(v - lastAppliedVolume) > 0.005) {
      musicStore.volume = v
      volumeCtl.setUser(v)
    }
  })
  volumeCtl.setNormalize(musicStore.normalizeVolume)
  watch(() => musicStore.normalizeVolume, on => volumeCtl.setNormalize(on))
```

（原 :189-191 的三行直连绑定整体删除，由上替代。）

3. 播放流程取流点——**playSong 主路径（约 :256，`const url = await adapter.getStreamUrl(song.id, quality)`）**改特性检测（注意 ：42 的 `resolveMusicForShare` 是分享点播解析，只要 URL 不需要 gain，**保持 getStreamUrl 不改**）：

```ts
        try {
          if (adapter.getStreamInfo) {
            const info = await adapter.getStreamInfo(song.id, quality)
            if (requestId !== playbackRequestSeq) return
            if (info?.url) {
              streamUrl = info.url
              volumeCtl.setTrackGain(info.gain, info.peak)
            }
          }
          else {
            const url = await adapter.getStreamUrl(song.id, quality)
            if (requestId !== playbackRequestSeq) return
            if (url) streamUrl = url
          }
        }
        catch {
          if (requestId !== playbackRequestSeq) return
        }
```

（换源路径 `switchToSource`（约 :434）同款处理；playSong 第 2 步跨源兜底命中分支喂 `volumeCtl.setTrackGain(fallback.gainInfo?.gain, fallback.gainInfo?.peak)`——Step 6 透传落地后 netease 兜底源带元数据，其余源自然 undefined。）

- [ ] **Step 4: desktop 设置 UI**

`apps/desktop/src/components/music/MusicPlayer.vue` 音质选单区（`:415` `:title="'音质'"` 的弹层内容里，音质选项列表之后）加一项开关（naive-ui `NSwitch`，按该文件现有弹层条目风格）：

```html
<div class="setting-row">
  <span>音量均衡</span>
  <n-switch :value="musicStore.normalizeVolume" size="small" @update:value="onToggleNormalize" />
</div>
```

script 加：

```ts
function onToggleNormalize(on: boolean) {
  musicStore.setNormalizeVolume(on)
}
```

（store 的 persist + watch 管线会把开关同步进控制器；条目 class 按现有样式命名惯例补一条居中样式即可。）

- [ ] **Step 5: tv 接线（useMusicPlayer.ts）**

> **审核纠错**：tv 与 desktop 同用 app-core `useAudioEngine`（`apps/tv/src/composables/useMusicPlayer.ts:35-37` 的双向 watch 与 desktop 逐字相同），**不是** mobile 的 innerAudio 模式。按 Step 3 desktop 同款接入（含 `lastAppliedVolume` 守卫，同样的塌缩风险）：

1. `createPlayer()` 内（engine 初始化后）建 `volumeCtl`：代码与 Step 3 第 2 块完全相同（`lastAppliedVolume` 守卫 + 双 watch + normalize watch），替换原 :35-37 三行。
2. playSong 取流点（:80 `const url = await adapter.getStreamUrl(song.id, quality)`）改 Step 3 第 3 块同款特性检测（含 `requestId` 守卫）。
3. `switchToSource`（:215）同款处理。

- [ ] **Step 6: cross-source 兜底透传 gain/peak**

`packages/shared/src/music/cross-source.ts:67`（`const url = await r.adapter.getStreamUrl(match.id, quality)`）改为特性检测，让跨源兜底命中网易歌时音量均衡不打折：

```ts
      const url = await (r.adapter.getStreamInfo
        ? r.adapter.getStreamInfo(match.id, quality).then(info => {
            if (info?.gain != null)
              gainInfo = { gain: info.gain, peak: info.peak }
            return info?.url || ''
          })
        : r.adapter.getStreamUrl(match.id, quality))
```

`tryCrossSource` 返回值扩展 `gainInfo?: { gain?: number, peak?: number }`（函数内声明 `let gainInfo`，命中时随返回对象带出）。三端兜底命中分支（mobile `useMusic.ts` fallback 分支 / desktop / tv `playSong` 第 2 步）从 `fallback.gainInfo` 喂 `setTrackGain`，替代原先粗暴的 `setTrackGain(undefined, undefined)` 重置。

`__tests__/cross-source.test.ts` 加一个用例：mock 一个带 `getStreamInfo` 的 adapter（返回 url+gain），断言 `tryCrossSource` 返回值带 `gainInfo`。

- [ ] **Step 7: 回归 + 手动验证**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music
```

预期：通过。手动（desktop dev）：播 netease歌 → 开「音量均衡」→ 切不同歌听响度一致性；关掉恢复。

- [ ] **Step 8: Commit**

```bash
git add packages/shared/src/music/stores/music.ts apps/mobile/src/composables/useMusic.ts apps/desktop/src/composables/useMusicPlayer.ts apps/desktop/src/components/music/MusicPlayer.vue apps/tv/src/composables/useMusicPlayer.ts
git commit -m "feat(music): 三端接线 getStreamInfo 音量均衡——desktop 设置开关，mobile/tv 引擎侧生效"
```

---

### Task 6: 淡入淡出时机（暂停/续播/切歌/APP seek）

**Files:**
- Modify: `apps/mobile/src/composables/useMusic.ts`
- Modify: `apps/desktop/src/composables/useMusicPlayer.ts`
- Modify: `apps/tv/src/composables/useMusicPlayer.ts`

时长常量（对齐 mygo `fade.go`）：暂停淡出 180ms、续播/新曲淡入 260ms。

- [ ] **Step 1: mobile togglePlay 淡出淡入**

`useMusic.ts` `togglePlay()` 播放分支改为（**注意：替换整个 `if (audio.src) {...}` 块，尾部原有的 `musicStore.togglePlay()` 一行删除**——两个分支已各自显式 setPlaying，留着它会双重翻转）：

```ts
    if (audio.src) {
      if (musicStore.playing) {
        // 暂停：先 180ms 淡出再 pause（直切在部分机型有「噗」声）
        const ctl = ensureVolumeCtl()
        musicStore.setPlaying(false) // UI 立即反馈，不等淡出
        if (volumeWorks) {
          ctl.fadeTo(0, 180, () => {
            audio.pause()
          })
        }
        else {
          audio.pause()
        }
      }
      else {
        // 显式置位：淡出未完的 180ms 窗口内快速点播放时，audio.play() 对
        // 「还在播的实例」是 no-op、onPlay 不触发——靠回调置位会把 store
        // 卡在 playing=false 而声音在播。这里直接置真，onPlay 再置一次无害。
        musicStore.setPlaying(true)
        audio.play()
        ensureVolumeCtl().fadeTo(1, 260) // 新 fade 以 gen 超越旧 fade，取消其 pause 回调
      }
    }
```

- [ ] **Step 2: mobile 切歌淡入**

`loadAndPlay` 起播段（Task 5 加的 `ctl.applyNow()` 位置）改为：新曲从头起播电平 0 → play 后 260ms 淡入：

```ts
  const ctl = ensureVolumeCtl()
  ctl.setNormalize(store.normalizeVolume)
  ctl.cancelFade()
  ctl.fadeTo(0, 0) // 新曲起播电平 0，play 后淡入
```

`audio.play()` 之后紧跟：

```ts
  ctl.fadeTo(1, 260)
```

- [ ] **Step 3: mobile APP seek 短淡入**

`seekTo()` 的 `#ifndef H5` 分支（stop → src → play 重建路径）。**先归零再淡入**——若从当前 fadeLevel（通常 1）直接 `fadeTo(1, 100)`，span<0.001 走"立即生效"分支，听不到任何渐变：

```ts
    audio.startTime = validTime
    if (musicStore.playing) {
      audio.stop()
      audio.src = lastSrc
      audio.startTime = validTime
      ensureVolumeCtl().fadeTo(0, 0) // stop 是瞬时硬切，淡出无意义；从 0 起播
      audio.play()
      ensureVolumeCtl().fadeTo(1, 100) // 短淡入遮重建起播的爆音
    }
```

（H5 分支 `audio.currentTime = seconds` 是连续播放不重建实例，无需处理。）

- [ ] **Step 4: stopMusic/睡眠定时清理**

`stopMusic()` 里 `destroyAudio()` 之前加 `volumeCtl?.cancelFade()`（dispose 由 destroyAudio 内做，Task 5 已加）。

- [ ] **Step 5: desktop / tv 同款时机**

desktop `useMusicPlayer.ts`：定位 togglePlay/pause 与 play 调用（`engine.play()`/`engine.pause()`），按 mobile 同款包 fade（apply 走 Task 5 的控制器，engine.setVolume 由控制器驱动）；切歌流程（playSong 主路径）在 `engine.play()` 后 `ctl.fadeTo(1, 260)`、起播前 `ctl.cancelFade(); ctl.fadeTo(0, 0)`。tv 同款。

- [ ] **Step 6: 手动验证清单**

- [ ] 暂停：声音 180ms 内滑落（无「噗」）
- [ ] 续播：260ms 渐入
- [ ] 切歌：新歌 260ms 渐入
- [ ] APP 真机拖进度条：重播起 100ms 渐入，无爆音
- [ ] 音量均衡开 + 淡出淡入叠加正常（三因子相乘）
- [ ] 不支持 volume 的 webview：播放/暂停行为不回归（直切）

- [ ] **Step 7: Commit**

```bash
git add apps/mobile/src/composables/useMusic.ts apps/desktop/src/composables/useMusicPlayer.ts apps/tv/src/composables/useMusicPlayer.ts
git commit -m "feat(music): 暂停/续播/切歌/seek 淡入淡出——三端统一 180ms 出 260ms 入"
```

---

### Task 7: 逐字歌词数据层（YRC 获取 + 解析 + store）

**Files:**
- Modify: `packages/shared/src/music/adapters/types.ts`（`LyricData.yrc`）
- Modify: `packages/shared/src/music/adapters/netease.ts`（`fetchYrc` + `getLyrics` 扩展）
- Create: `packages/shared/src/music/word-lyrics.ts`
- Modify: `packages/shared/src/music/stores/music.ts`（`wordLyricYrc` 瞬态 + `setLyric` 三参）
- Modify: `packages/shared/src/music/index.ts`（导出）
- Test: `packages/shared/src/music/__tests__/word-lyrics.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

新建 `packages/shared/src/music/__tests__/word-lyrics.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { buildWordLines, parseYRC, spreadWords } from '../word-lyrics'

describe('parseYRC', () => {
  it('解析行/词时间轴，词间空格并入前词', () => {
    const yrc = [
      '[10200,6000](10200,600,0)一(10800,500,0)句(11300,800,0)话(12100,700,0) ',
      '[17200,4000](17200,900,0)唱(18100,600,0)到(18700,1000,0)',
    ].join('\n')
    const lines = parseYRC(yrc)
    expect(lines).toHaveLength(2)
    expect(lines[0].time).toBeCloseTo(10.2, 3)
    expect(lines[0].end).toBeCloseTo(16.2, 3)
    expect(lines[0].timed).toBe(true)
    // 第 4 项 (12100,700,0) 后跟纯空格 → 并入前词「话」
    expect(lines[0].words.map(w => w.text)).toEqual(['一', '句', '话 '])
    expect(lines[0].text).toBe('一句话')
    expect(lines[1].words[0].start).toBeCloseTo(17.2, 3)
  })

  it('非歌词行（元数据 JSON 行）跳过', () => {
    expect(parseYRC('{"t":0,"c":[["ti","歌名"]]}\n[0,1000](0,500,0)词')).toHaveLength(1)
  })

  it('空串返回空数组', () => {
    expect(parseYRC('')).toEqual([])
  })
})

describe('spreadWords', () => {
  it('CJK 单字成词、拉丁按空格分词（空格随前词），占行时长 85%', () => {
    const words = spreadWords('hello 世界 ok', 10, 20)
    expect(words.map(w => w.text)).toEqual(['hello ', '世', '界', 'ok'])
    const span = words.at(-1)!.end - words[0].start
    expect(span).toBeLessThanOrEqual(10 * 0.85 + 1e-6)
  })

  it('按字数比例分摊时长', () => {
    const words = spreadWords('甲乙丙丁', 0, 8) // 4 字 → 每字 8*0.85/4=1.7s
    expect(words[0].start).toBe(0)
    expect(words[1].start - words[0].start).toBeCloseTo(1.7, 3)
  })

  it('空文本返回空数组', () => {
    expect(spreadWords('', 0, 5)).toEqual([])
  })
})

describe('buildWordLines', () => {
  it('有 YRC 用逐字时间轴；翻译 1.5s 容差就近挂载', () => {
    const lrc = '[00:10.20]一句话\n[00:17.20]唱到'
    const tlyric = '[00:10.50]one line\n[00:19.00]too far' // 第二条距 17.2s 超 1.5s → 丢弃
    const yrc = '[10200,6000](10200,600,0)一'
    const lines = buildWordLines(lrc, tlyric, yrc)
    expect(lines).toHaveLength(1)
    expect(lines[0].timed).toBe(true)
    expect(lines[0].translation).toBe('one line')
  })

  it('无 YRC 降级行级 + spreadWords 推算（timed=false）', () => {
    const lines = buildWordLines('[00:00.00]甲乙\n[00:06.00]丙', '', '')
    expect(lines).toHaveLength(2)
    expect(lines[0].timed).toBe(false)
    expect(lines[0].words.map(w => w.text)).toEqual(['甲', '乙'])
    expect(lines[0].end).toBeCloseTo(6, 3) // 下一行起点截断
  })

  it('翻译挂到最近空行且不覆盖已挂载行', () => {
    const lines = buildWordLines('[00:01.00]A\n[00:02.00]B', '[00:01.10]甲\n[00:01.20]乙', '')
    expect(lines[0].translation).toBe('甲')
    expect(lines[1].translation).toBe('乙')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music/__tests__/word-lyrics.test.ts
```

预期：FAIL，模块不存在。

- [ ] **Step 3: 类型 + adapter 扩展**

`types.ts` `LyricData` 加字段：

```ts
export interface LyricData {
  rawLrc: string
  translation?: string
  /** 网易逐字歌词（YRC）原始文本；仅 netease 源可能下发，其他源恒空 */
  yrc?: string
}
```

`netease.ts` 常量区加：

```ts
const LYRIC_V1_EAPI = 'https://interface3.music.163.com/eapi/song/lyric/v1'
```

类内加方法（`getLyrics` 旁）：

```ts
  /** eapi song/lyric/v1 拿逐字歌词（YRC 仅客户端 API 下发）。失败静默空串 */
  private async fetchYrc(songId: string): Promise<string> {
    const payload = JSON.stringify({
      id: Number.parseInt(songId, 10),
      cp: false,
      tv: 0,
      lv: 0,
      rv: 0,
      kv: 0,
      yv: 0,
      ytv: 0,
      yrv: 0,
      header: this.buildEapiHeader(),
    })
    const eparams = encryptEApi(LYRIC_V1_EAPI, payload)
    const body = `params=${encodeURIComponent(eparams)}`
    try {
      const data = await this.postRequest<any>(LYRIC_V1_EAPI, body, this.buildHeaders())
      return typeof data?.yrc?.lyric === 'string' ? data.yrc.lyric : ''
    }
    catch {
      return ''
    }
  }
```

`getLyrics` 整体替换为（现网实现 + yrc 并发，weapi lrc/tlyric 逻辑原样保留）：

```ts
  async getLyrics(songId: string): Promise<LyricData> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      csrf_token: '',
      id: songId,
      lv: -1,
      tv: -1,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    const [data, yrc] = await Promise.all([
      this.postRequest<any>(LYRIC_API, body, this.buildHeaders()).catch(() => null),
      this.fetchYrc(songId).catch(() => ''),
    ])
    if (!data)
      return { rawLrc: '' }
    const rawLrc = data?.lrc?.lyric || ''
    const translation = data?.tlyric?.lyric || ''
    return { rawLrc, translation: translation || undefined, yrc: yrc || undefined }
  }
```

（与原实现的差异：原 `try { ... } catch { return { rawLrc: '' } }` 拆成 `.catch(() => null)` + 判空——因为 yrc 请求不能被 weapi 失败连带吞掉；`yrc` 空串归一为 `undefined`，避免空字段进歌词缓存。）

- [ ] **Step 4: 实现 word-lyrics.ts**

新建 `packages/shared/src/music/word-lyrics.ts`：

```ts
import { parseLyrics } from './composables/useMusicLyrics'

/**
 * 逐字歌词模型与解析。YRC 格式与降级策略对齐 mygo-cloudmusic lyrics.go：
 * 行 `[startMs,durMs]`、词 `(startMs,durMs,0)文本`；无 YRC 时按字数把行时长
 * 的 85% 摊给各词（留 15% 换气）；翻译按时间就近挂载（1.5s 容差）——YRC 行
 * 时间与 LRC 存在细微偏差，不能按行号对齐。
 */

export interface LyricWord {
  text: string
  start: number
  end: number
}

export interface WordLyricLine {
  time: number
  end: number
  text: string
  translation?: string
  words: LyricWord[]
  /** words 是否来自逐字时间轴（false=按字数推算） */
  timed: boolean
}

const YRC_LINE = /^\[(\d+),(\d+)\]/
const YRC_WORD = /\((\d+),(\d+),\d+\)([^(]*)/g

export function parseYRC(yrc: string): WordLyricLine[] {
  const out: WordLyricLine[] = []
  for (const raw of yrc.split('\n')) {
    const m = raw.match(YRC_LINE)
    if (!m)
      continue
    const start = Number(m[1]) / 1000
    const line: WordLyricLine = {
      time: start,
      end: start + Number(m[2]) / 1000,
      text: '',
      words: [],
      timed: true,
    }
    YRC_WORD.lastIndex = m[0].length
    let w: RegExpExecArray | null
    while ((w = YRC_WORD.exec(raw))) {
      const ws = Number(w[1]) / 1000
      const text = w[3]
      if (!text.trim()) {
        // 词间空格并入前词（对齐 mygo parseYRC）
        if (line.words.length)
          line.words[line.words.length - 1].text += ' '
        continue
      }
      line.words.push({ text, start: ws, end: ws + Number(w[2]) / 1000 })
    }
    line.text = line.words.map(x => x.text).join('').trim()
    if (line.text)
      out.push(line)
  }
  out.sort((a, b) => a.time - b.time)
  return out
}

function isCJK(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0
  return (cp >= 0x4E00 && cp <= 0x9FFF) // CJK 统一表意
    || (cp >= 0x3400 && cp <= 0x4DBF) // 扩展 A
    || (cp >= 0x3040 && cp <= 0x30FF) // 平假名/片假名
    || (cp >= 0xAC00 && cp <= 0xD7AF) // 谚文音节
}

/** 无逐字时间轴时：CJK 单字成词、拉丁串按空格，按有效字数摊分行时长的 85% */
export function spreadWords(text: string, start: number, end: number): LyricWord[] {
  const words: string[] = []
  let cur = ''
  const flush = () => {
    if (cur) {
      words.push(cur)
      cur = ''
    }
  }
  for (const ch of text) {
    if (/\s/.test(ch)) {
      if (cur) {
        cur += ' ' // 空格随前词（与 parseYRC 语义一致）
        flush()
      }
    }
    else if (isCJK(ch)) {
      flush()
      words.push(ch)
    }
    else {
      cur += ch
    }
  }
  flush()
  if (!words.length)
    return []
  const counts = words.map(x => [...x.trim()].length || 1)
  const total = counts.reduce((a, b) => a + b, 0)
  const span = (end - start) * 0.85
  let at = start
  return words.map((x, i) => {
    const d = (span * counts[i]) / total
    const word = { text: x, start: at, end: at + d }
    at += d
    return word
  })
}

/** 组装逐字行：YRC 优先，降级行级推算；翻译就近挂载（1.5s 容差，只填空行） */
export function buildWordLines(lrc: string, translation: string, yrc: string): WordLyricLine[] {
  let lines = yrc ? parseYRC(yrc) : []
  if (!lines.length) {
    const basic = parseLyrics(lrc).filter(l => l.text)
    lines = basic.map((l, i) => {
      const next = basic[i + 1]
      const end = Math.min(l.time + 6, next ? next.time : l.time + 6)
      return {
        time: l.time,
        end,
        text: l.text,
        words: spreadWords(l.text, l.time, end),
        timed: false,
      }
    })
  }
  for (const t of parseLyrics(translation)) {
    if (!t.text)
      continue
    let best = -1
    let bestGap = 1.5
    for (let i = 0; i < lines.length; i++) {
      const gap = Math.abs(lines[i].time - t.time)
      if (gap < bestGap) {
        best = i
        bestGap = gap
      }
    }
    if (best >= 0 && !lines[best].translation)
      lines[best].translation = t.text
  }
  return lines
}
```

- [ ] **Step 5: store 扩展 + 三端 setLyric 传参**

`stores/music.ts`：瞬态区（`lyricTranslation` 旁）加：

```ts
  /** 逐字歌词原文（YRC，仅 netease）。瞬态不持久化，与 lyricText 同生命周期 */
  const wordLyricYrc = ref('')
```

`play()` 与 `stop()` 里随 `lyricText.value = ''` 一并 `wordLyricYrc.value = ''`；`setLyric` 扩展签名：

```ts
  function setLyric(text: string, translation?: string, yrc?: string) {
    lyricText.value = text
    lyricTranslation.value = translation || ''
    wordLyricYrc.value = yrc || ''
  }
```

return 加 `wordLyricYrc`。

`setLyric` 全部调用点补第三参（`grep -rn "setLyric(lyric" apps packages` 逐一改，空参调用不动）：

- `apps/mobile/src/composables/useMusic.ts:195` 与 `:494` → `store.setLyric(lyric.rawLrc, lyric.translation, lyric.yrc)`
- `apps/desktop/src/composables/useMusicPlayer.ts:318 / :463 / :545` → 同款
- `apps/desktop/src/components/music/MusicPlayer.vue:261` → 同款
- `apps/tv/src/composables/useMusicPlayer.ts:139` → 同款

`index.ts` 加导出：

```ts
export * from './word-lyrics'
```

- [ ] **Step 6: 跑测试确认通过 + 回归**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music
```

预期：全部通过（存量 `lyrics.test.ts` 不受影响——`LyricData` 是加可选字段）。

- [ ] **Step 7: Commit**

```bash
git add packages/shared/src/music apps/mobile/src/composables/useMusic.ts apps/desktop/src/composables/useMusicPlayer.ts apps/desktop/src/components/music/MusicPlayer.vue apps/tv/src/composables/useMusicPlayer.ts
git commit -m "feat(music): 逐字歌词数据层——eapi lyric/v1 拉取 YRC + 解析/降级/翻译就近挂载，store 透传三端"
```

---

### Task 8: mobile 播放页逐字渲染

**Files:**
- Modify: `apps/mobile/src/pages-sub/music-player/index.vue`

- [ ] **Step 1: script 接线**

import 区（`:3`）：`parseLyrics` 从导入里**删掉**（词级化后无消费点，留着是死代码），换成：

```ts
import { findActiveLyricIndex, buildWordLines, getAllMusicPlatforms, getMusicAdapter, isSameSong } from '@zplayer/shared/music'
import type { WordLyricLine } from '@zplayer/shared/music'
```

computed 区：**删除 `parsedLyrics`（:98）与 `translationLines`（:49）两个 computed**（模板与 onLyricTap 全部切到 wordLines 后成死代码），新增：

```ts
/** 逐字行：YRC 优先，行级降级（words 按字数推算）；结构上是 LyricLine 超集，findActiveLyricIndex 直接可用 */
const wordLines = computed(() =>
  buildWordLines(musicStore.lyricText, musicStore.lyricTranslation, musicStore.wordLyricYrc))

/** 该行第 wi 个词在 t 时刻是否已唱（行级推算词同样适用） */
function isWordSung(line: WordLyricLine, wi: number, t: number): boolean {
  if (wi < line.words.length - 1)
    return t >= line.words[wi].start
  return t >= line.words[wi].start || t >= line.end // 末词以行推进兜底
}
```

`activeLyricIdx`（:114）数据源换掉；`onLyricTap`（:150）同步换数据源：

```ts
const activeLyricIdx = computed(() => findActiveLyricIndex(wordLines.value, musicStore.currentTime + musicStore.lyricOffset))
```

```ts
function onLyricTap(idx: number) {
  const line = wordLines.value[idx]
  if (line) seekTo(line.time)
}
```

- [ ] **Step 2: 模板逐字渲染（仅当前行±1 词级，其余行整行文本）**

> **审核决策（用户已选）**：全部行词级渲染在 APP 端是百行 × 20-40 span ≈ 3000+ 节点（现状行级约 100），老 webview 有卡顿风险；只有当前行在逐字点亮，**active±1 行渲染词级、其余行渲染 `line.text` 单节点**——节点数与现状持平，视觉零损失。

歌词区（:336 `scroll-view` 内的行渲染，现状 `parsedLyrics` 的 `v-for`）改为：

```html
<view
  v-for="(line, idx) in wordLines"
  :id="`lyric-${idx}`"
  :key="idx"
  :class="['lyric-line', { active: idx === activeLyricIdx }]"
  @tap="onLyricTap(idx)"
>
  <!-- active±1 行：词级渲染（逐字点亮只发生在这里） -->
  <view v-if="Math.abs(idx - activeLyricIdx) <= 1" class="lyric-words">
    <text
      v-for="(w, wi) in line.words"
      :key="wi"
      class="lyric-word"
      :class="{ sung: idx < activeLyricIdx || (idx === activeLyricIdx && isWordSung(line, wi, musicStore.currentTime + musicStore.lyricOffset)) }"
    >{{ w.text }}</text>
  </view>
  <!-- 其余行：整行单节点（节点数与现状行级持平） -->
  <text v-else class="lyric-word">{{ line.text }}</text>
  <view v-if="line.translation" class="lyric-trans">{{ line.translation }}</view>
</view>
```

（现状行内纯文本 `{{ line.text }}` 渲染分支与 `translationLines` 模板分支一并删除——翻译已并入 `wordLines`。）

- [ ] **Step 3: 样式**

style 区加（尺寸/色值对齐该页现有 `--lyric-fs`、active 行主色变量）：

```css
.lyric-words {
  display: inline;
}

.lyric-word {
  color: var(--zy-text, #d5d5d5); /* 与非 active 行现有色一致：按页面实际变量替换 */
  transition: color 0.18s ease;
}

.lyric-line.active .lyric-word.sung {
  color: var(--zy-accent, #fff); /* 与 active 行主色一致：按页面实际变量替换 */
  font-weight: 600;
}
```

- [ ] **Step 4: 手动验证**

- [ ] 播放带 YRC 的网易热门歌（如周杰伦/林俊杰热门曲）：当前行逐字点亮，进度与歌声基本同步
- [ ] 无 YRC 的歌（B 站/其他源）：行级高亮不回归，词按推算时间渐亮
- [ ] 翻译行显示正常（含 YRC 偏移场景：翻译贴在正确行下）
- [ ] 歌词字号/偏移/3D 倾斜开关不回归
- [ ] 点行 seek（`onLyricTap`）不回归

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src/pages-sub/music-player/index.vue
git commit -m "feat(music): mobile 播放页逐字歌词渲染——YRC 优先、行级推算降级，词级渐亮"
```

---

### Task 9: desktop MusicPlayer 逐字渲染

**Files:**
- Modify: `apps/desktop/src/components/music/MusicPlayer.vue`

- [ ] **Step 1: script 接线**

import（:11）追加 `buildWordLines` 与 `import type { WordLyricLine } from '@zplayer/shared/music'`（`parseLyrics` 从导入删除）；computed 区（`lyrics` :75 / `translationLines` :76）替换为：

```ts
const wordLines = computed<WordLyricLine[]>(() =>
  buildWordLines(musicStore.lyricText, musicStore.lyricTranslation, musicStore.wordLyricYrc))
```

`activeIdx`（:106）数据源换 `wordLines.value`。`lyrics` / `translationLines` 删除前先 `grep -n "lyrics\b\|translationLines"` 确认无其他消费点（:527 `v-if="!lyrics.length"` 的空态判断同步换成 `wordLines`）。script 加 `isWordSung`（Task 8 Step 1 同款实现）。

- [ ] **Step 2: 模板渲染（保留现有行点击 seek）**

> **审核纠错**：该文件 `:540` 已有现成的行点击跳转 `@click="player.seekTo(line.time)"`——保留原绑定，只换数据源与行内渲染，不要发明新 handler。

`:535` 的 `v-for="(line, i) in lyrics"` 换 `wordLines`，行内文本（:542 `<p class="room-lyric-line">{{ line.text }}</p>`）替换为「active±1 词级、其余整行」（与 Task 8 Step 2 同策略；`on` class 与 hover 样式挂在原 `.room-lyric-line` 上不动）：

```html
<div
  v-for="(line, i) in wordLines"
  :key="i"
  :class="['room-lyric-row', { on: i === activeIdx }]"
  @click="player.seekTo(line.time)"
>
  <p v-if="Math.abs(i - activeIdx) <= 1" class="room-lyric-line">
    <span
      v-for="(w, wi) in line.words"
      :key="wi"
      class="lyric-word"
      :class="{ sung: i < activeIdx || (i === activeIdx && isWordSung(line, wi, musicStore.currentTime + musicStore.lyricOffset)) }"
    >{{ w.text }}</span>
  </p>
  <p v-else class="room-lyric-line">{{ line.text }}</p>
  <p v-if="line.translation" class="room-lyric-trans">{{ line.translation }}</p>
</div>
```

（行容器的 class 名按现状实际结构调整——现状 `on` 类与点击热区在哪个元素上就保留在哪，只动行内文本节点。）

- [ ] **Step 3: 样式 + 验证**

样式同 Task 8 Step 3（色值用 desktop 该组件现有 active 行变量）。手动验证清单同 Task 8 Step 4（desktop dev 下）。

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src/components/music/MusicPlayer.vue
git commit -m "feat(music): desktop 播放器逐字歌词渲染——与 mobile 同构降级链"
```

---

### Task 10: 搜索建议 shared 层（adapter + debounce composable）

**Files:**
- Modify: `packages/shared/src/music/adapters/types.ts`（`MusicSuggestion` + 可选 `searchSuggest`）
- Modify: `packages/shared/src/music/adapters/netease.ts`（实现）
- Create: `packages/shared/src/music/composables/useSearchSuggest.ts`
- Modify: `packages/shared/src/music/index.ts`（导出）
- Test: `packages/shared/src/music/__tests__/search-suggest.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

新建 `packages/shared/src/music/__tests__/search-suggest.test.ts`：

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSearchSuggest } from '../composables/useSearchSuggest'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('useSearchSuggest', () => {
  it('输入停顿 220ms 后才请求', async () => {
    const get = vi.fn(async () => [{ kind: 'song' as const, id: '1', name: 'n' }])
    const { suggestions, onInput } = useSearchSuggest(get)
    onInput('周杰')
    vi.advanceTimersByTime(100)
    expect(get).not.toHaveBeenCalled()
    vi.advanceTimersByTime(120)
    expect(get).toHaveBeenCalledWith('周杰')
    await vi.advanceTimersByTimeAsync(0)
    expect(suggestions.value).toHaveLength(1)
  })

  it('连续输入只发最后一次（防抖合并）', async () => {
    const get = vi.fn(async () => [])
    const { onInput } = useSearchSuggest(get)
    onInput('a')
    vi.advanceTimersByTime(100)
    onInput('ab')
    vi.advanceTimersByTime(100)
    onInput('abc')
    await vi.advanceTimersByTimeAsync(220)
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('abc')
  })

  it('迟到响应不覆盖新输入的结果（gen 守卫）', async () => {
    let resolveFirst!: (v: any[]) => void
    const get = vi.fn((kw: string) => kw === 'a'
      ? new Promise<any[]>(r => resolveFirst = r)
      : Promise.resolve([{ kind: 'song' as const, id: '2', name: 'b' }]))
    const { suggestions, onInput } = useSearchSuggest(get)
    onInput('a')
    await vi.advanceTimersByTimeAsync(220)
    onInput('ab')
    await vi.advanceTimersByTimeAsync(220)
    resolveFirst([{ kind: 'song' as const, id: '1', name: 'a' }])
    await vi.advanceTimersByTimeAsync(0)
    expect(suggestions.value.map(s => s.id)).toEqual(['2'])
  })

  it('空关键词清空且不发请求；dismiss 中止在途', async () => {
    const get = vi.fn(async () => [{ kind: 'song' as const, id: '1', name: 'n' }])
    const { suggestions, loading, onInput, dismiss } = useSearchSuggest(get)
    onInput('  ')
    await vi.advanceTimersByTimeAsync(300)
    expect(get).not.toHaveBeenCalled()
    expect(suggestions.value).toEqual([])

    onInput('x')
    await vi.advanceTimersByTimeAsync(220)
    expect(suggestions.value).toHaveLength(1)
    dismiss()
    expect(suggestions.value).toEqual([])
    expect(loading.value).toBe(false)
  })

  it('请求失败静默清空', async () => {
    const get = vi.fn(async () => { throw new Error('net') })
    const { suggestions, loading, onInput } = useSearchSuggest(get)
    onInput('x')
    await vi.advanceTimersByTimeAsync(220)
    expect(suggestions.value).toEqual([])
    expect(loading.value).toBe(false)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music/__tests__/search-suggest.test.ts
```

预期：FAIL，模块不存在。

- [ ] **Step 3: 类型 + adapter 实现**

`types.ts` 加：

```ts
/** 搜索联想项（输入过程中实时返回；跨源聚合留给调用方，本类型单源单条） */
export interface MusicSuggestion {
  kind: 'song' | 'artist' | 'album' | 'playlist'
  id: string
  name: string
  /** 副标题：歌手名 / 创建者昵称等 */
  detail?: string
}
```

`IMusicAdapter` 加可选方法（`searchPage` 附近）：

```ts
  /** 可选扩展：输入联想（220ms 防抖由 useSearchSuggest 统一处理） */
  searchSuggest?(keyword: string): Promise<MusicSuggestion[]>
```

`netease.ts` 实现（web API 明文 GET，无需加密——对齐 mygo `search_suggest.go`；接口字段 `order` 是网易的类型权重序）：

```ts
  async searchSuggest(keyword: string): Promise<MusicSuggestion[]> {
    try {
      const res = await useHttpClient().request<any>({
        url: `https://music.163.com/api/search/suggest/web?s=${encodeURIComponent(keyword)}`,
        method: 'GET',
        headers: this.buildHeaders(),
      })
      const r = res?.data?.result || {}
      const byKind: Record<string, MusicSuggestion[]> = {}
      byKind.songs = (r.songs || []).map((s: any) => ({
        kind: 'song',
        id: String(s.id),
        name: s.name || '',
        detail: (s.artists || []).map((a: any) => a.name).join(', '),
      }))
      byKind.artists = (r.artists || []).map((a: any) => ({ kind: 'artist', id: String(a.id), name: a.name || '' }))
      byKind.albums = (r.albums || []).map((a: any) => ({ kind: 'album', id: String(a.id), name: a.name || '', detail: a.artist?.name }))
      byKind.playlists = (r.playlists || []).map((p: any) => ({ kind: 'playlist', id: String(p.id), name: p.name || '', detail: p.creator?.nickname }))
      const out: MusicSuggestion[] = []
      for (const k of [...(Array.isArray(r.order) ? r.order : []), 'songs', 'artists', 'albums', 'playlists']) {
        if (byKind[k]) {
          out.push(...byKind[k])
          delete byKind[k] // order 与默认序重叠时只取一次
        }
      }
      return out.slice(0, 10)
    }
    catch {
      return []
    }
  }
```

（import 区把 `MusicSuggestion` 并入现有 type import。）

- [ ] **Step 4: 实现 useSearchSuggest.ts**

新建 `packages/shared/src/music/composables/useSearchSuggest.ts`：

```ts
import { ref } from 'vue'
import type { MusicSuggestion } from '../adapters/types'

/** 输入停顿多久后请求联想（对齐 mygo ui_suggest.go suggestDelay） */
export const SUGGEST_DEBOUNCE_MS = 220

/**
 * 搜索联想状态机：防抖 + gen 守卫（迟到响应不覆盖新输入）。
 * 数据源由调用方注入（netease searchSuggest），UI 端只管 onInput/dismiss。
 */
export function useSearchSuggest(fetcher: (keyword: string) => Promise<MusicSuggestion[]>) {
  const suggestions = ref<MusicSuggestion[]>([])
  const loading = ref(false)
  let timer: ReturnType<typeof setTimeout> | null = null
  let gen = 0

  function onInput(keyword: string) {
    const q = keyword.trim()
    if (timer)
      clearTimeout(timer)
    if (!q) {
      gen++
      suggestions.value = []
      loading.value = false
      return
    }
    loading.value = true
    const myGen = ++gen
    timer = setTimeout(async () => {
      try {
        const list = await fetcher(q)
        if (myGen === gen)
          suggestions.value = list
      }
      catch {
        if (myGen === gen)
          suggestions.value = []
      }
      finally {
        if (myGen === gen)
          loading.value = false
      }
    }, SUGGEST_DEBOUNCE_MS)
  }

  function dismiss() {
    gen++
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    suggestions.value = []
    loading.value = false
  }

  return { suggestions, loading, onInput, dismiss }
}
```

`index.ts` 加：

```ts
export * from './composables/useSearchSuggest'
```

- [ ] **Step 5: 跑测试确认通过**

```bash
pnpm --filter @zplayer/shared exec vitest run src/music/__tests__/search-suggest.test.ts
```

预期：5 passed。

- [ ] **Step 6: Commit**

```bash
git add packages/shared/src/music
git commit -m "feat(music): 搜索联想——netease suggest/web 接口 + 防抖/gen 守卫 composable"
```

---

### Task 11: mobile 搜索页联想 UI

**Files:**
- Modify: `apps/mobile/src/pages-sub/music/search/index.vue`

- [ ] **Step 1: script 接线**

import 区加：

```ts
import { useSearchSuggest, type MusicSuggestion } from '@zplayer/shared/music'
import { getMusicAdapter } from '@zplayer/shared/music'
```

（`getMusicAdapter` 若已导入则不重复。）script 区（`keyword` :26 附近）加：

```ts
const neteaseAdapter = getMusicAdapter('netease')
const { suggestions, loading: suggestLoading, onInput: onSuggestInput, dismiss: dismissSuggest } = useSearchSuggest(
  kw => neteaseAdapter?.searchSuggest ? neteaseAdapter.searchSuggest(kw) : Promise.resolve([]),
)

/** 输入态 = 有关键词但尚未提交搜索（默认态/结果态之外的第三态） */
const suggesting = computed(() => !!keyword.value.trim() && !hasSearched.value)
```

（`hasSearched` 若页面无此状态变量，用 `results.value.length > 0 || loading.value` 等价的"已提交"判据；或加 `const hasSearched = ref(false)`，提交搜索时置 true、清空关键词时置 false——与页面现有"默认态/结果态"切换逻辑对齐，见 :129 清空重置处。）

- [ ] **Step 2: 输入事件挂接（进现有函数，不新建 handler）**

> **审核锚点**：页面已有现成挂接点——`onInput(e: { detail: { value: string } })`（:43，输入框 `v-model="keyword"` + `@confirm="onConfirm"`）与 `doSearch(kw?: string)`（:89）。

现有 `onInput` 内（其「清空关键词重置默认态」逻辑保留）追加一行：

```ts
function onInput(e: { detail: { value: string } }) {
  // ……现有逻辑（清空重置等）
  onSuggestInput(e.detail.value)
}
```

若输入框模板上没有 `@input` 绑定（只有 v-model），给输入框补 `@input="onInput"`。`doSearch` 成功路径与 onInput 的清空分支里调 `dismissSuggest()`；`doSearch` 提交时置 `hasSearched.value = true` 使联想面板让位结果列表。

- [ ] **Step 3: 联想面板模板**

默认态区块（:271 `<!-- 默认态：历史 + 热门 -->`）外包一层条件，插入联想态分支：

```html
<!-- 输入态：联想（对齐 mygo：第一项固定「搜索 'q'」，其后按网易权重序） -->
<view v-if="suggesting" class="suggest-panel">
  <view class="suggest-item" @tap="doSearch(keyword)">
    <text class="suggest-icon">🔍</text>
    <text class="suggest-main">搜索“{{ keyword.trim() }}”</text>
  </view>
  <view v-if="suggestLoading" class="suggest-item suggest-muted">正在联想…</view>
  <view
    v-for="s in suggestions"
    :key="s.kind + s.id"
    class="suggest-item"
    @tap="onSuggestTap(s)"
  >
    <text class="suggest-main">{{ s.name }}</text>
    <text v-if="s.detail" class="suggest-sub">{{ s.detail }}</text>
    <text class="suggest-kind">{{ kindLabel(s.kind) }}</text>
  </view>
  <view v-if="!suggestLoading && !suggestions.length" class="suggest-item suggest-muted">暂无联想</view>
</view>

<!-- 默认态：历史 + 热门（原有内容，v-else） -->
```

script 加：

```ts
const KIND_LABEL: Record<MusicSuggestion['kind'], string> = {
  song: '单曲',
  artist: '歌手',
  album: '专辑',
  playlist: '歌单',
}
function kindLabel(k: MusicSuggestion['kind']) {
  return KIND_LABEL[k]
}

/** 联想项点击：单曲→以歌名发起搜索；歌手/专辑/歌单→跳对应详情页 */
function onSuggestTap(s: MusicSuggestion) {
  dismissSuggest()
  if (s.kind === 'song') {
    doSearch(s.name) // 复用页面现有"以关键词搜索"入口（函数名以实际为准）
    return
  }
  if (s.kind === 'artist') {
    uni.navigateTo({ url: `/pages-sub/music/artist/index?id=${s.id}` })
    return
  }
  if (s.kind === 'playlist') {
    uni.navigateTo({ url: `/pages-sub/music/playlist/index?id=${s.id}` })
    return
  }
  // album：mobile 暂无专辑详情页时降级为搜索该专辑名
  doSearch(s.name)
}
```

（`doSearch` 与 artist/playlist 子页路由以页面/项目实际为准——`apps/mobile/src/pages-sub/music/artist`、`playlist` 目录已存在，路由路径用 `definePage` 生成的实际路径。）

- [ ] **Step 4: 样式 + 验证**

样式按页面现有列表条目风格补 `.suggest-panel/.suggest-item/.suggest-main/.suggest-sub/.suggest-kind/.suggest-muted`（主标题左、kind 标签右、sub 灰色小字次行）。手动验证：

- [ ] 输入"周杰"停顿 → 联想出现，含单曲/歌手混合
- [ ] 连续快速输入无闪烁（防抖）
- [ ] 点歌手联想 → 歌手页；点"搜索 'q'" → 结果列表
- [ ] 清空关键词 → 回默认态（历史+热门）
- [ ] 断网 → "暂无联想"，不阻塞手动搜索

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src/pages-sub/music/search/index.vue
git commit -m "feat(music): mobile 搜索页输入联想——单曲/歌手/专辑/歌单直达"
```

---

### Task 12: desktop 搜索页联想 UI

**Files:**
- Modify: `apps/desktop/src/views/music/MusicSearch.vue`

- [ ] **Step 1: 接线**

import 加 `useSearchSuggest, type MusicSuggestion`（`@zplayer/shared/music`）与 `getMusicAdapter`（若未导）。script（`keyword` :24 附近）加：

```ts
const neteaseAdapter = getMusicAdapter('netease')
const { suggestions, loading: suggestLoading, onInput: onSuggestInput, dismiss: dismissSuggest } = useSearchSuggest(
  kw => neteaseAdapter?.searchSuggest ? neteaseAdapter.searchSuggest(kw) : Promise.resolve([]),
)
```

- [ ] **Step 2: 输入框联想层（进现有 onInput）**

> **审核锚点**：该页已有 `onInput()`（:144）与 `doSearch(kwOverride?: string)`（:117），联想挂接进现有函数。

现有 `onInput()` 内追加 `onSuggestInput(keyword.value)`；`doSearch` 成功路径与清空处调 `dismissSuggest()`。输入框下方（结果列表之上）加联想浮层（绝对定位面板，naive-ui 风格随该页现有卡片）：

```html
<div v-if="keyword.trim() && !hasSubmitted" class="suggest-panel">
  <div class="suggest-item" @click="onSubmitSearch(keyword)">
    <span class="suggest-main">搜索“{{ keyword.trim() }}”</span>
  </div>
  <div v-if="suggestLoading" class="suggest-item suggest-muted">正在联想…</div>
  <template v-for="s in suggestions" :key="s.kind + s.id">
    <div class="suggest-item" @click="onSuggestTap(s)">
      <span class="suggest-main">{{ s.name }}</span>
      <span v-if="s.detail" class="suggest-sub">{{ s.detail }}</span>
      <span class="suggest-kind">{{ KIND_LABEL[s.kind] }}</span>
    </div>
  </template>
</div>
```

script 加 `KIND_LABEL`（Task 11 同款映射）与 `onSuggestTap`：song → 现有搜索提交函数；artist → 路由到歌手详情页（该页现有歌手跳转方式，如 `router.push({ name: 'music-artist', params: { id: s.id } })` 以实际路由为准）；album/playlist → 若无对应详情路由则以名称搜索。

- [ ] **Step 3: 样式 + 验证**

`.suggest-panel`（白/暗色卡片、圆角、阴影）与 `.suggest-item`（hover 高亮）按该页现有 NCard/NList 风格。验证清单同 Task 11 Step 4。

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src/views/music/MusicSearch.vue
git commit -m "feat(music): desktop 搜索页输入联想——与 mobile 同源同交互"
```

---

### Task 13: 收尾 — 全量回归 + type-check + 文档回写

**Files:**
- Modify: `CLAUDE.md`（音乐模块约定补一段）
- Modify: `docs/MYGO-CLOUDMUSIC-STUDY-2026-11.md`（P0 批次标记完成）

- [ ] **Step 1: 全量测试**

```bash
pnpm test
```

预期：mobile + shared + m3u8-strip 全绿（cover.test.ts 7 用例预先失败除外——memory `project-cover-test-preexisting-fail`）。

- [ ] **Step 2: type-check**

```bash
pnpm type-check
```

预期：新增代码 0 错误（存量错误若有，对照 memory `project-interrupt-reason-type-mismatch` 先确认是否预先存在）。

- [ ] **Step 3: 真机验收清单（H5 + APP）**

- [ ] VIP 歌（网易 fee=1）原源被试听拦截 → 跨源兜底 toast「已切换到 XX 源」→ 完整播放（非 30s 断）
- [ ] 音量均衡开：切 3 首响度差异大的歌，响度趋同；关：恢复
- [ ] 暂停/续播淡出淡入（APP 真机 + H5）
- [ ] 逐字歌词（网易热门歌）与歌声同步；B 站歌行级不回归
- [ ] 搜索联想（H5 走 /__proxy/、APP 直连）两端可用
- [ ] eapi 稳定性：连续播 20 首网易歌无「无法获取播放地址」（device ID 固定生效）

- [ ] **Step 4: 文档回写**

`CLAUDE.md`「Music 适配器」节追加（保持既有条目风格）：

```markdown
- **2026-11 mygo 对齐批次**：`netease.ts` 新增可选扩展 `getStreamInfo`（url + gain/peak/level，eapi 通道；`freeTrialInfo` 试听片段判不可播）；eapi header 走 `buildEapiHeader()`（PC 客户端伪装 + `netease-device` store 持久化 52 位 deviceId，**不得再硬编码**）。音量三因子（user²×均衡×fade）由 `createVolumeController` 统一合成，三端接线于各自 useMusicPlayer；逐字歌词 `word-lyrics.ts`（YRC 优先/行级推算降级/翻译 1.5s 就近挂载），`setLyric` 三参（text, translation, yrc）；搜索联想 `useSearchSuggest`（220ms 防抖 + gen 守卫）。
```

`docs/MYGO-CLOUDMUSIC-STUDY-2026-11.md` §5 表格 P0 行标注「已完成（本计划）」。

- [ ] **Step 5: 最终 Commit**

```bash
git add CLAUDE.md docs/MYGO-CLOUDMUSIC-STUDY-2026-11.md
git commit -m "docs(music): mygo 对齐批次收尾——CLAUDE.md 约定回写 + 调研标记完成"
```

---

## Self-Review 记录（2026-11-02 plan-eng-review 审核后更新）

**第一轮自查**（写计划时）：覆盖核对无遗漏、类型一致、锚点适配说明到位。

**第二轮独立审核**（对照真实代码逐锚点验证，14 项发现全部已修入上文）：

| # | 级别 | 发现 | 修复 |
|---|---|---|---|
| 1 | P0 | desktop 反向音量 watch 死循环（`engine.setVolume` 同步更新 `engine.volume` ref → 合成值被当用户音量回写 → 塌缩） | T5 S3 重写为 `lastAppliedVolume` 守卫（用户选定） |
| 2 | P0 | T4 "三因子相乘"测试数学错（`setTrackGain(6.02,1)` 的 peak=1 触顶 k=1，断言 0.25 必挂） | 改 `setTrackGain(2.02, 0.5)` → k=2 |
| 3 | P0 | T3 测试缺 pinia 初始化（`buildEapiHeader → useNeteaseDeviceStore()` 抛 no active Pinia） | beforeEach 补 `setActivePinia(createPinia())` |
| 4 | P0 | tv 接线模式写错——tv 用 app-core `useAudioEngine`（:35-37 与 desktop 同款双向 watch），非 mobile innerAudio | T5 S5 重写为 desktop 同款（含守卫） |
| 5 | P1 | APP seek 淡入无效（fadeTo(1,100) 从 fadeLevel=1 出发 span≈0 走立即分支） | play 前 `fadeTo(0,0)` 归零再淡入 |
| 6 | P1 | togglePlay 快速双击竞态（淡出窗口内 play() 是 no-op → onPlay 不触发 → store 卡 false） | play 分支显式 `setPlaying(true)`；明确删尾部 `togglePlay()` |
| 7 | P1 | desktop 取流锚点引错（:42 是 resolveMusicForShare 分享解析，不需要 gain） | 锚点改 playSong :256；:42 明确不改 |
| 8 | P1 | T7 getLyrics 是占位代码（违反 no-placeholder 铁律） | 用现网完整实现替换（weapi catch 拆开，yrc 不被连带吞） |
| 9 | P2 | T3 weapi mock 的 br 正则是死代码（br 在加密 params 内） | mock 改固定 URL + 诚实注释 |
| 10 | P2 | T8 切 wordLines 后 parsedLyrics/translationLines/parseLyrics 成死代码；onLyricTap(:150) 仍读旧源 | 明确删除清单 + onLyricTap 换源 |
| 11 | P2 | T9 多余发明 onLyricLineClick（desktop :540 已有 `@click="player.seekTo(line.time)"`） | 保留原绑定只换数据源 |
| 12 | P2 | T11/T12 锚点未用现成函数（mobile onInput(e):43 / doSearch:89；desktop onInput():144 / doSearch:117） | 挂接进现有函数 |
| 13 | 流程 | eapi header 行为变化拖到 T13 才验证太晚 | T2 加 H5 dev 冒烟步骤（含失效时的止损指令） |
| 14 | 性能 | 全行词级渲染 = APP 端 3000+ DOM 节点（现状约 100） | 用户选定：仅 active±1 行词级，其余整行（T8/T9 同步） |

**审核新增项**：T4 补「fade 进行中 dispose」用例；T5 加 Step 6（cross-source 透传 gain/peak，用户选定现在做）；T5 步骤号顺延（S7 = 回归验证）。

**第三轮修正**（2026-11-02，T1/T2 落地后回读真实代码，2 项已修入 T3 上文）：

| # | 级别 | 发现 | 修复 |
|---|---|---|---|
| 15 | P0 | 计划写于 T1 之前：假定 `getEAPIDownloadUrl` / `getWeApiDownloadUrl` 返回**裸响应项**，但 T1 已把 `pickNeteaseStream` 的调用下沉进这两个方法（都返回 `...?.url`）。照旧计划执行会把试听拦截拆散、漏掉一侧 | Step 4 重写：两个方法改名为 `fetchEapiStreamItem` / `fetchWeapiStreamItem`，各自**保留** `pickNeteaseStream` 调用，只把返回类型从 `string \| null` 拓宽为 `MusicStreamInfo \| null` |
| 16 | P0 | `MusicStreamInfo` 只声明 `url/gain/peak/level` 4 字段，但 T3 Step 1 的断言是 `toEqual` 6 键全等（含 `type` / `size`）——按计划实现必挂 | `MusicStreamInfo` 补齐 `type?` / `size?`；删掉 `netease.ts` 本地重复的 `NeteaseStreamItem`，`pickNeteaseStream` 直接返回 `MusicStreamInfo` |

**遗留风险**（接受）：① `vi.mock('@zplayer/shared/core')` 在 shared 自引用包内的解析——若失败，回退方案是给 `postRequest` 加 protected 注入缝；② APP 端 `InnerAudioContext.volume` 支持度——`volumeWorks` 降级旗标兜底，行为退化为现状直切；③ YRC 行时间与歌声的同步精度受 timeupdate 节拍（~250ms）限制，快速 Rap 会跳字——接受（mygo 同为轮询驱动）。
