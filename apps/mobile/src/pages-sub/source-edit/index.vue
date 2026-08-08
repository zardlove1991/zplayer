<script setup lang="ts">

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})
import { useSiteStore } from '@zplayer/shared/video'
import type { Site } from '@zplayer/shared/video'
import { useSiteHealth } from '@/composables/useSiteHealth'
import { summarizeTestResult } from '@/utils/site-health/format'
import { scheduleDataSync } from '@/utils/webdav'
import type { SiteHealth } from '@/types/site-health'

const siteStore = useSiteStore()
const { checkOneInline } = useSiteHealth()
const testing = ref(false)
const testResult = ref<SiteHealth | null>(null)

function buildPreviewSite(): Site {
  const ext = form.type === 'bilibili'
    ? { rid: bilibiliRid.value }
    : form.ext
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
      form.ext = site.ext || {}
      if (site.type === 'bilibili') bilibiliRid.value = site.ext?.rid || 3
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
  const ext = form.type === 'bilibili' ? { rid: bilibiliRid.value } : form.ext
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
  // App 端使用 Native.js 调用 Android 系统文件选择器
  try {
    const Intent = plus.android.importClass('android.content.Intent')
    const mainActivity = plus.android.runtimeMainActivity()
    const intent = new Intent(Intent.ACTION_GET_CONTENT)
    intent.setType('application/json')
    intent.addCategory(Intent.CATEGORY_OPENABLE)
    const REQUEST_CODE = 1001
    mainActivity.startActivityForResult(intent, REQUEST_CODE)
    plus.android.implements('io.dcloud.feature.uniapp.AbsActivityResultListener', {
      onActivityResult(code: number, resultCode: number, data: any) {
        if (resultCode === -1 && data) {
          const uri = data.getData()
          const ContentResolver = plus.android.importClass('android.content.ContentResolver')
          const resolver = mainActivity.getContentResolver()
          const inputStream = resolver.openInputStream(uri)
          const BufferedReader = plus.android.importClass('java.io.BufferedReader')
          const InputStreamReader = plus.android.importClass('java.io.InputStreamReader')
          const reader = new BufferedReader(new InputStreamReader(inputStream, 'UTF-8'))
          const sb = new (plus.android.importClass('java.lang.StringBuilder'))()
          let line = reader.readLine()
          while (line !== null) {
            sb.append(line)
            line = reader.readLine()
          }
          reader.close()
          inputStream.close()
          const jsonStr = sb.toString()
          try {
            handleImport(JSON.parse(jsonStr))
          } catch {
            uni.showToast({ title: 'JSON 格式错误', icon: 'none' })
          }
        }
      },
    })
    plus.android.addEventListener('activityResult', (e: any) => {
      if (e?.requestCode === REQUEST_CODE) {
        // handled by listener above
      }
    })
  } catch {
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
      <text class="edit-title">{{ isEdit ? '编辑数据源' : '添加数据源' }}</text>
    </view>

    <view class="form">
      <view class="field">
        <text class="field-label">名称</text>
        <input class="field-input" v-model="form.name" placeholder="给数据源起个名" placeholder-class="field-placeholder" />
      </view>
      <view class="field" v-if="form.type !== 'bilibili'">
        <text class="field-label">API 地址</text>
        <input class="field-input" v-model="form.url" placeholder="http://..." placeholder-class="field-placeholder" />
      </view>
      <view class="field">
        <text class="field-label">适配器类型</text>
        <wd-picker :columns="adapterTypes" v-model="form.type" label-key="label" value-key="value">
          <view class="field-picker">
            <text class="field-picker-text">{{ adapterTypes.find(t => t.value === form.type)?.label }}</text>
            <wd-icon name="arrow-right" size="14px" color="var(--zy-text-secondary)" />
          </view>
        </wd-picker>
      </view>
      <view class="field" v-if="form.type === 'bilibili'">
        <text class="field-label">B站分区</text>
        <wd-picker :columns="bilibiliPartitions" v-model="bilibiliRid" label-key="label" value-key="value">
          <view class="field-picker">
            <text class="field-picker-text">{{ bilibiliPartitions.find(p => p.value === bilibiliRid)?.label || '音乐' }}</text>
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
        <text class="save-text">{{ isEdit ? '保存修改' : '添加数据源' }}</text>
      </view>
      <view class="delete-btn" @tap="remove" v-if="isEdit">
        <text class="delete-text">删除</text>
      </view>
    </view>

    <view class="import-row">
      <view class="import-btn" @tap="importJson">
        <wd-icon name="folder-open" size="18px" color="var(--zy-accent)" />
        <text class="import-text">从文件导入</text>
      </view>
      <view class="import-btn" @tap="showImportSheet = true">
        <wd-icon name="edit" size="18px" color="var(--zy-accent)" />
        <text class="import-text">粘贴导入</text>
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
          class="paste-area"
          v-model="importText"
          placeholder="粘贴数据源 JSON 内容..."
          placeholder-class="field-placeholder"
          :maxlength="-1"
          auto-height
        />
        <view class="paste-confirm" @tap="confirmPasteImport">
          <text class="paste-confirm-text">确认导入</text>
        </view>
      </view>
      <wd-gap :height="50" />
    </wd-action-sheet>
  </view>
</template>

<style lang="scss" scoped>
.edit-page {
  min-height: 100vh;
  background: var(--zy-bg);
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
