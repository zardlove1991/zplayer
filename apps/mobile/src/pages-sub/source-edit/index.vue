<script setup lang="ts">

import type { Site, ProbeResult } from '@zplayer/shared/video'
import type { SiteHealth } from '@/types/site-health'
import { probeSite, normalizeProbeTarget, findExistingSite, suggestSiteName, summarizeProbeFailure } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import { useSiteHealth } from '@/composables/useSiteHealth'
import { onAppJsonFilePicked, startAppJsonFilePick } from '@/utils/app-file-picker'
import { summarizeTestResult } from '@/utils/site-health/format'
import { scheduleDataSync } from '@/utils/webdav'
definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const siteStore = useSiteStore()
const { checkOneInline } = useSiteHealth()
const testing = ref(false)
const testResult = ref<SiteHealth | null>(null)

function buildPreviewSite(): Site {
  const ext = resolveFormExt()
  return {
    id: 'preview',
    name: form.name || 'preview',
    url: form.url,
    type: form.type,
    enabled: form.enabled,
    ext,
  }
}

async function onTestConnection() {
  if (form.type !== 'bilibili' && !form.url.trim()) {
    uni.showToast({ title: '请先填写地址', icon: 'none' })
    return
  }
  testing.value = true
  testResult.value = null
  try {
    testResult.value = await checkOneInline(buildPreviewSite())
  }
  finally {
    testing.value = false
  }
}

// ===== 贴 URL 智能装源（粘贴链接自动识别，Stremio addon 式体验）=====
const showProbePopup = ref(false)
const probeUrl = ref('')
const probing = ref(false)
const probeResult = ref<ProbeResult | null>(null)
const selectedWinner = ref(0)
const probeName = ref('')

function openProbe() {
  showProbePopup.value = true
}

function closeProbe() {
  showProbePopup.value = false
  probeUrl.value = ''
  probing.value = false
  probeResult.value = null
  selectedWinner.value = 0
  probeName.value = ''
}

async function startProbe() {
  if (probing.value) return
  const check = normalizeProbeTarget(probeUrl.value)
  if (!check.ok) {
    uni.showToast({ title: check.reason, icon: 'none' })
    return
  }
  probing.value = true
  probeResult.value = null
  try {
    const result = await probeSite(check.url)
    probeResult.value = result
    if (result.winners.length) {
      selectedWinner.value = 0
      probeName.value = suggestSiteName(result.url)
    } else {
      uni.showToast({ title: '未识别出 CMS 源，可手动填写', icon: 'none' })
    }
  } catch (e: any) {
    uni.showToast({ title: e?.message || '探测失败', icon: 'none' })
  } finally {
    probing.value = false
  }
}

function applyProbeToForm() {
  const r = probeResult.value
  const w = r?.winners[selectedWinner.value]
  if (!r || !w) return
  if (findExistingSite(siteStore.sites, r.url, w.type)) {
    uni.showToast({ title: '该源已存在（仍可通过下方保存强制重复添加）', icon: 'none' })
  }
  form.name = probeName.value.trim() || suggestSiteName(r.url)
  form.url = r.url
  form.type = w.type
  // 探测验证时用的 ext 必须原样带回（alist 两种形态 / appys-v2 的 api 就是 ext，
  // 丢了=保存即废源）。w.ext === '' 也是合法结论（t4-drpys 的 extend= 空参），
  // hasStringExt 显式标记走 string 通道，不能用真值判断折叠。
  // 编辑态进来的旧站 ext 在此被探测结果覆盖，属预期（探测就是重新识别该站）。
  originalStringExt.value = w.ext ?? ''
  hasStringExt.value = w.ext !== undefined
  form.ext = {}
  closeProbe()
}

const adapterTypes = [
  { label: 'T1 JSON', value: 't1' },
  { label: 'T0 XML', value: 't0' },
  { label: 'T4 Drpys', value: 't4-drpys' },
  { label: 'T4 DrpyJs0', value: 't4-drpyjs0' },
  { label: 'T4 Catvod', value: 't4-catvod' },
  { label: 'T3 Alist', value: 't3-alist' },
  { label: 'T3 AppYsV2', value: 't3-appys-v2' },
  { label: 'Bilibili', value: 'bilibili' },
]

const bilibiliPartitions = [
  { label: '音乐', value: 3 },
  { label: '番剧', value: 1 },
  { label: '电视剧', value: 11 },
  { label: '电影', value: 23 },
  { label: '纪录片', value: 177 },
  { label: '影视', value: 181 },
  { label: '数码', value: 95 },
  { label: '知识', value: 36 },
  { label: '科技', value: 188 },
  { label: '娱乐', value: 5 },
  { label: '生活', value: 160 },
  { label: '鬼畜', value: 119 },
]

const editId = ref('')
const form = reactive({
  name: '',
  url: '',
  type: 't1' as Site['type'],
  enabled: true,
  ext: {} as Record<string, any>,
})
const bilibiliRid = ref(3)
// 编辑 string ext 站点时暂存原始 ext(t3 系 API 地址等),保存/预览时原样带回。
// hasStringExt 显式标记 string 通道激活 —— 空串 '' 是合法 string ext(t4-drpys 的 extend=),
// 不能用真值判断折叠进 object 通道,否则探测验证过 ext='' 的源保存后变成 '{}' 漂移失效。
const originalStringExt = ref('')
const hasStringExt = ref(false)

/** 表单 ext 的最终写回值:bilibili 用 rid;string ext 站点用原始 string;其余用表单 */
function resolveFormExt(): string | Record<string, any> {
  if (form.type === 'bilibili') return { rid: bilibiliRid.value }
  if (hasStringExt.value) return originalStringExt.value
  return form.ext
}

const isEdit = computed(() => !!editId.value)

watch([() => form.type, bilibiliRid], ([type, rid]) => {
  if (type === 'bilibili') {
    const label = bilibiliPartitions.find(p => p.value === rid)?.label || '音乐'
    const autoName = `B站·${label}`
    if (!form.name || form.name.startsWith('B站·')) {
      form.name = autoName
    }
  }
})

// 粘贴导入
const importText = ref('')
const showImportSheet = ref(false)

onLoad((options: any) => {
  if (options.id) {
    editId.value = options.id
    const site = siteStore.sites.find(s => s.id === options.id)
    if (site) {
      form.name = site.name
      form.url = site.url
      form.type = site.type
      form.enabled = site.enabled
      // ext 现在是 string | object 双形态(聚合插件导入 string ext,2026-09 批次 2.3.2)。
      // 表单只编辑 object 形态;string ext(t3 系 API 地址等)原样保存在 originalStringExt,
      // 保存/预览时优先带回 —— 否则改个名字保存就会把 string ext 覆盖成 {},源直接不可用
      // (2026-09 审查 P1-1)
      if (typeof site.ext === 'string') {
        originalStringExt.value = site.ext
        hasStringExt.value = true
        form.ext = {}
      } else {
        originalStringExt.value = ''
        hasStringExt.value = false
        form.ext = site.ext || {}
      }
      if (site.type === 'bilibili') {
        const extObj = typeof site.ext === 'object' && site.ext ? site.ext : undefined
        bilibiliRid.value = extObj?.rid || 3
      }
    }
    else {
      originalStringExt.value = ''
      hasStringExt.value = false
    }
  }
})

function save() {
  if (!form.name.trim()) {
    uni.showToast({ title: '请填写名称', icon: 'none' })
    return
  }
  if (form.type !== 'bilibili' && !form.url.trim()) {
    uni.showToast({ title: '请填写地址', icon: 'none' })
    return
  }
  const ext = resolveFormExt()
  if (isEdit.value) {
    siteStore.updateSite(editId.value, { ...form, ext })
  } else {
    siteStore.addSite({ id: `site_${Date.now()}`, ...form, ext })
  }
  scheduleDataSync()
  uni.showToast({ title: '已保存', icon: 'success' })
  setTimeout(() => uni.navigateBack(), 500)
}

function remove() {
  if (!editId.value) return
  uni.showModal({
    title: '确认删除',
    content: `删除「${form.name}」？`,
    success: (res) => {
      if (res.confirm) {
        siteStore.removeSite(editId.value)
        scheduleDataSync()
        uni.navigateBack()
      }
    },
  })
}

const desktopTypeMap: Record<number, Site['type']> = {
  0: 't0',
  1: 't1',
  3: 't3-alist',
  4: 't4-drpys',
}

function normalizeImport(raw: any): Site[] {
  let list: any[] = []
  if (Array.isArray(raw)) {
    list = raw
  } else if (raw.site && Array.isArray(raw.site)) {
    list = raw.site
  } else {
    return []
  }
  return list
    .map((s: any) => ({
      id: s.id || `site_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: s.name || '',
      url: s.api || s.url || '',
      type: (typeof s.type === 'number' ? desktopTypeMap[s.type] : s.type) || 't1',
      enabled: s.isActive ?? s.enabled ?? true,
    }))
    .filter((s: Site) => s.name && (s.url || s.type === 'bilibili'))
}

function handleImport(data: any) {
  const sites = normalizeImport(data)
  if (sites.length === 0) {
    uni.showToast({ title: '未找到有效数据源', icon: 'none' })
    return
  }
  siteStore.importSites(sites)
  scheduleDataSync()
  uni.showToast({ title: `导入 ${sites.length} 个`, icon: 'success' })
  setTimeout(() => uni.navigateBack(), 500)
}

function importJson() {
  // #ifdef H5
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async (e: any) => {
    const file = e.target.files[0]
    if (!file) return
    try {
      handleImport(JSON.parse(await file.text()))
    } catch {
      uni.showToast({ title: 'JSON 格式错误', icon: 'none' })
    }
  }
  input.click()
  // #endif

  // #ifdef APP-VUE
  // App 端系统文件选择器 —— 走 utils/app-file-picker 单例桥。旧实现在本函数里每次
  // plus.android.implements 注册新监听且无法注销,第 N 次导入选一次文件触发 N 次
  // handleImport(2026-09 审计 4.1)。
  onAppJsonFilePicked((jsonStr: string) => {
    try {
      handleImport(JSON.parse(jsonStr))
    } catch {
      uni.showToast({ title: 'JSON 格式错误', icon: 'none' })
    }
  })
  if (!startAppJsonFilePick()) {
    // Native.js 不可用，回退到粘贴导入
    showImportSheet.value = true
  }
  // #endif

  // #ifndef H5 || APP-VUE
  showImportSheet.value = true
  // #endif
}

function confirmPasteImport() {
  if (!importText.value.trim()) {
    uni.showToast({ title: '请粘贴 JSON 内容', icon: 'none' })
    return
  }
  try {
    handleImport(JSON.parse(importText.value))
  } catch {
    uni.showToast({ title: 'JSON 格式错误', icon: 'none' })
  }
}

function goBack() {
  uni.navigateBack()
}
</script>

<template>
  <view class="edit-page">
    <view class="edit-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="edit-title">
        {{ isEdit ? '编辑数据源' : '添加数据源' }}
      </text>
    </view>

    <view class="form">
      <view class="probe-entry" @tap="openProbe">
        <text class="probe-entry-text">
          粘贴链接自动识别
        </text>
        <wd-icon name="arrow-right" size="14px" color="var(--zy-accent)" />
      </view>
      <view class="field">
        <text class="field-label">
          名称
        </text>
        <input v-model="form.name" class="field-input" placeholder="给数据源起个名" placeholder-class="field-placeholder">
      </view>
      <view v-if="form.type !== 'bilibili'" class="field">
        <text class="field-label">
          API 地址
        </text>
        <input v-model="form.url" class="field-input" placeholder="http://..." placeholder-class="field-placeholder">
      </view>
      <view class="field">
        <text class="field-label">
          适配器类型
        </text>
        <wd-picker v-model="form.type" :columns="adapterTypes" label-key="label" value-key="value">
          <view class="field-picker">
            <text class="field-picker-text">
              {{ adapterTypes.find(t => t.value === form.type)?.label }}
            </text>
            <wd-icon name="arrow-right" size="14px" color="var(--zy-text-secondary)" />
          </view>
        </wd-picker>
      </view>
      <view v-if="form.type === 'bilibili'" class="field">
        <text class="field-label">
          B站分区
        </text>
        <wd-picker v-model="bilibiliRid" :columns="bilibiliPartitions" label-key="label" value-key="value">
          <view class="field-picker">
            <text class="field-picker-text">
              {{ bilibiliPartitions.find(p => p.value === bilibiliRid)?.label || '音乐' }}
            </text>
            <wd-icon name="arrow-right" size="14px" color="var(--zy-text-secondary)" />
          </view>
        </wd-picker>
      </view>
      <view class="field test-row">
        <wd-button
          size="small"
          plain
          :loading="testing"
          :disabled="testing"
          @tap="onTestConnection"
        >
          测试连接
        </wd-button>
        <text v-if="testResult" class="test-result" :class="`test-${testResult.status}`">
          {{ summarizeTestResult(testResult) }}
        </text>
      </view>
    </view>

    <view class="actions">
      <view class="save-btn" @tap="save">
        <text class="save-text">
          {{ isEdit ? '保存修改' : '添加数据源' }}
        </text>
      </view>
      <view v-if="isEdit" class="delete-btn" @tap="remove">
        <text class="delete-text">
          删除
        </text>
      </view>
    </view>

    <view class="import-row">
      <view class="import-btn" @tap="importJson">
        <wd-icon name="folder-open" size="18px" color="var(--zy-accent)" />
        <text class="import-text">
          从文件导入
        </text>
      </view>
      <view class="import-btn" @tap="showImportSheet = true">
        <wd-icon name="edit" size="18px" color="var(--zy-accent)" />
        <text class="import-text">
          粘贴导入
        </text>
      </view>
    </view>

    <!-- 粘贴导入 ActionSheet -->
    <wd-action-sheet
      v-model="showImportSheet"
      title="粘贴 JSON 导入"
      :close-on-click-action="true"
    >
      <view class="paste-sheet">
        <textarea
          v-model="importText"
          class="paste-area"
          placeholder="粘贴数据源 JSON 内容..."
          placeholder-class="field-placeholder"
          :maxlength="-1"
          auto-height
        />
        <view class="paste-confirm" @tap="confirmPasteImport">
          <text class="paste-confirm-text">
            确认导入
          </text>
        </view>
      </view>
      <wd-gap :height="50" />
    </wd-action-sheet>

    <!-- 粘贴链接自动识别弹层 -->
    <wd-popup v-model="showProbePopup" position="bottom" :safe-area-inset-bottom="true" :z-index="500" custom-style="border-radius: 24rpx 24rpx 0 0; max-height: 80vh;" @close="closeProbe">
      <view class="probe-sheet">
        <view class="probe-sheet-head">
          <text class="probe-sheet-title">
            粘贴链接自动识别
          </text>
          <wd-icon name="close" size="18px" color="var(--zy-text-secondary)" @tap="closeProbe" />
        </view>
        <view class="probe-input-row">
          <input
            v-model="probeUrl"
            class="probe-input"
            placeholder="粘贴源 API 地址…"
            placeholder-class="field-placeholder"
            :disabled="probing"
          >
          <view class="probe-go" :class="{ busy: probing }" @tap="startProbe">
            <text class="probe-go-text">
              {{ probing ? '识别中' : '开始识别' }}
            </text>
          </view>
        </view>

        <view v-if="probing || probeResult" class="probe-attempts">
          <text
            v-for="a in probeResult?.attempts ?? []"
            :key="`${a.type}:${a.form ?? ''}`"
            class="probe-chip"
            :class="a.ok ? 'is-ok' : 'is-bad'"
          >
            {{ a.type }}{{ a.form ? `·${a.form}` : '' }} {{ a.ok ? `✓ ${a.categoryCount}` : '✗' }}
          </text>
        </view>

        <template v-if="probeResult?.winners.length">
          <view class="probe-winners">
            <view
              v-for="(w, i) in probeResult.winners"
              :key="`${w.type}:${w.form ?? ''}`"
              class="probe-winner"
              :class="{ active: selectedWinner === i }"
              @tap="selectedWinner = i"
            >
              <text class="probe-winner-type">
                {{ w.type }}{{ w.form ? ` · ${w.form}` : '' }}
              </text>
              <text class="probe-winner-meta">
                {{ w.categories.length }} 个分类
              </text>
            </view>
          </view>
          <view class="field">
            <text class="field-label">
              名称
            </text>
            <input v-model="probeName" class="field-input" placeholder="站名建议，可改">
          </view>
          <view v-if="probeResult.winners[selectedWinner]?.sample.length" class="probe-samples">
            <text v-for="v in probeResult.winners[selectedWinner]!.sample" :key="v.id" class="probe-sample">
              {{ v.name }}
            </text>
          </view>
          <view class="probe-apply" @tap="applyProbeToForm">
            <text class="probe-apply-text">
              填入表单
            </text>
          </view>
        </template>

        <view v-else-if="probeResult && !probeResult.winners.length" class="probe-fail">
          <text class="probe-fail-title">
            未能识别出 CMS 源，逐类型失败原因：
          </text>
          <text v-for="line in summarizeProbeFailure(probeResult)" :key="line" class="probe-fail-line">
            {{ line }}
          </text>
          <text class="probe-fail-hint">
            可关闭弹层改用手动填写表单
          </text>
        </view>
      </view>
    </wd-popup>
  </view>
</template>

<style lang="scss" scoped>
.edit-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

/* ===== 贴 URL 智能装源 ===== */
.probe-entry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 22rpx 28rpx;
  border-bottom: 1rpx solid var(--zy-border);
  background: color-mix(in srgb, var(--zy-accent) 6%, transparent);
}
.probe-entry-text {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-accent);
}
.probe-sheet {
  padding: 28rpx 32rpx calc(28rpx + env(safe-area-inset-bottom));
}
.probe-sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20rpx;
}
.probe-sheet-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}
.probe-input-row {
  display: flex;
  gap: 16rpx;
}
.probe-input {
  flex: 1;
  height: 72rpx;
  padding: 0 20rpx;
  border-radius: 12rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  font-size: 24rpx;
  color: var(--zy-text);
}
.probe-go {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 28rpx;
  border-radius: 12rpx;
  background: var(--zy-accent);
}
.probe-go.busy {
  opacity: 0.6;
}
.probe-go-text {
  font-size: 24rpx;
  color: #fff;
}
.probe-attempts {
  display: flex;
  flex-wrap: wrap;
  gap: 10rpx;
  margin-top: 20rpx;
}
.probe-chip {
  font-size: 20rpx;
  padding: 4rpx 14rpx;
  border-radius: 999rpx;
  border: 1rpx solid var(--zy-border);
  color: var(--zy-text-secondary);
}
.probe-chip.is-ok {
  color: var(--zy-accent);
  border-color: color-mix(in srgb, var(--zy-accent) 40%, transparent);
  background: color-mix(in srgb, var(--zy-accent) 10%, transparent);
}
.probe-chip.is-bad {
  opacity: 0.6;
}
.probe-winners {
  display: flex;
  flex-wrap: wrap;
  gap: 12rpx;
  margin-top: 20rpx;
}
.probe-winner {
  padding: 14rpx 20rpx;
  border-radius: 12rpx;
  border: 1rpx solid var(--zy-border);
}
.probe-winner.active {
  border-color: var(--zy-accent);
  background: color-mix(in srgb, var(--zy-accent) 10%, transparent);
}
.probe-winner-type {
  display: block;
  font-size: 24rpx;
  font-weight: 600;
  color: var(--zy-text);
}
.probe-winner-meta {
  font-size: 20rpx;
  color: var(--zy-text-secondary);
}
.probe-samples {
  display: flex;
  flex-wrap: wrap;
  gap: 10rpx;
  padding: 0 28rpx 20rpx;
}
.probe-sample {
  font-size: 20rpx;
  color: var(--zy-text-secondary);
  background: var(--zy-bg-card);
  border-radius: 8rpx;
  padding: 6rpx 14rpx;
  max-width: 320rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.probe-apply {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 80rpx;
  margin: 10rpx 0 0;
  border-radius: 12rpx;
  background: var(--zy-accent);
}
.probe-apply-text {
  font-size: 28rpx;
  font-weight: 600;
  color: #fff;
}
.probe-fail {
  margin-top: 20rpx;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}
.probe-fail-title {
  font-size: 24rpx;
  font-weight: 600;
  color: var(--zy-text);
}
.probe-fail-line {
  font-size: 20rpx;
  color: var(--zy-text-secondary);
  word-break: break-all;
}
.probe-fail-hint {
  margin-top: 10rpx;
  font-size: 20rpx;
  color: var(--zy-text-secondary);
}


.edit-header {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 56rpx 24rpx 16rpx;
}

.back-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.edit-title {
  font-size: 34rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.form {
  margin: 24rpx 32rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  overflow: hidden;
  border: 1rpx solid var(--zy-border);
}

.field {
  padding: 24rpx 28rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child { border-bottom: none; }
}

.field-label {
  display: block;
  font-size: 22rpx;
  color: var(--zy-text-dim);
  margin-bottom: 12rpx;
  letter-spacing: 1px;
}

.field-input {
  width: 100%;
  font-size: 28rpx;
  color: var(--zy-text);
  background: transparent;
  border: none;
  padding: 0;
}

.field-placeholder {
  color: var(--zy-text-dim);
}

.field-picker {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.field-picker-text {
  font-size: 28rpx;
  color: var(--zy-text);
}

.actions {
  padding: 0 32rpx;
  margin-top: 40rpx;
}

.save-btn {
  padding: 28rpx;
  background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
  border-radius: 14rpx;
  text-align: center;
  box-shadow: 0 4rpx 16rpx rgba(var(--zy-accent-rgb), 0.25);
}

.save-text {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-bg);
}

.delete-btn {
  padding: 24rpx;
  margin-top: 20rpx;
  border-radius: 14rpx;
  text-align: center;
  border: 1rpx solid rgba(239, 68, 68, 0.3);
  background: rgba(239, 68, 68, 0.06);
}

.delete-text {
  font-size: 28rpx;
  color: #ef4444;
}

.import-row {
  padding: 48rpx 32rpx;
  display: flex;
  gap: 24rpx;
}

.import-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12rpx;
  padding: 24rpx;
  border-radius: 14rpx;
  border: 1rpx dashed rgba(var(--zy-accent-rgb), 0.4);
}

.import-text {
  font-size: 28rpx;
  color: var(--zy-accent);
}

/* Paste Sheet */
.paste-sheet {
  padding: 0 32rpx;
}

.paste-area {
  width: 100%;
  min-height: 200rpx;
  padding: 24rpx;
  font-size: 24rpx;
  color: var(--zy-text);
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
  box-sizing: border-box;
}

.paste-confirm {
  margin-top: 24rpx;
  padding: 22rpx;
  background: var(--zy-accent);
  border-radius: 12rpx;
  text-align: center;
}

.paste-confirm-text {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-bg);
}

.test-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 0 8rpx;
}
.test-result {
  font-size: 24rpx;
  flex: 1;
  word-break: break-all;
}
.test-healthy { color: #4caf50; }
.test-unhealthy { color: #f44336; }
</style>
