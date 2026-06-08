<script setup lang="ts">

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})
import { useSiteStore } from '@/stores/site'
import type { Site } from '@/stores/site'

const siteStore = useSiteStore()

const adapterTypes = [
  { label: 'T1 JSON', value: 't1' },
  { label: 'T0 XML', value: 't0' },
  { label: 'T4 Drpys', value: 't4-drpys' },
  { label: 'T4 DrpyJs0', value: 't4-drpyjs0' },
  { label: 'T4 Catvod', value: 't4-catvod' },
  { label: 'T3 Alist', value: 't3-alist' },
  { label: 'T3 AppYsV2', value: 't3-appys-v2' },
]

const editId = ref('')
const form = reactive({
  name: '',
  url: '',
  type: 't1' as Site['type'],
  enabled: true,
})

const isEdit = computed(() => !!editId.value)

onLoad((options: any) => {
  if (options.id) {
    editId.value = options.id
    const site = siteStore.sites.find(s => s.id === options.id)
    if (site) {
      form.name = site.name
      form.url = site.url
      form.type = site.type
      form.enabled = site.enabled
    }
  }
})

function save() {
  if (!form.name.trim() || !form.url.trim()) {
    uni.showToast({ title: '请填写名称和地址', icon: 'none' })
    return
  }
  if (isEdit.value) {
    siteStore.updateSite(editId.value, { ...form })
  } else {
    siteStore.addSite({ id: `site_${Date.now()}`, ...form })
  }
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
    .filter((s: Site) => s.name && s.url)
}

function handleImport(data: any) {
  const sites = normalizeImport(data)
  if (sites.length === 0) {
    uni.showToast({ title: '未找到有效数据源', icon: 'none' })
    return
  }
  siteStore.importSites(sites)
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
  // #ifndef H5
  uni.chooseFile({
    count: 1,
    extension: ['.json'],
    success: (res) => {
      uni.getFileSystemManager().readFile({
        filePath: res.tempFilePaths[0],
        encoding: 'utf8',
        success: (readRes) => {
          try {
            handleImport(JSON.parse(readRes.data as string))
          } catch {
            uni.showToast({ title: 'JSON 格式错误', icon: 'none' })
          }
        },
      })
    },
  })
  // #endif
}

function goBack() {
  uni.navigateBack()
}
</script>

<template>
  <view class="edit-page">
    <view class="edit-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="#1a1a2e" />
      </view>
      <text class="edit-title">{{ isEdit ? '编辑数据源' : '添加数据源' }}</text>
    </view>

    <view class="form">
      <view class="field">
        <text class="field-label">名称</text>
        <input class="field-input" v-model="form.name" placeholder="给数据源起个名" placeholder-class="field-placeholder" />
      </view>
      <view class="field">
        <text class="field-label">API 地址</text>
        <input class="field-input" v-model="form.url" placeholder="http://..." placeholder-class="field-placeholder" />
      </view>
      <view class="field">
        <text class="field-label">适配器类型</text>
        <wd-picker :columns="adapterTypes" v-model="form.type" label-key="label" value-key="value">
          <view class="field-picker">
            <text class="field-picker-text">{{ adapterTypes.find(t => t.value === form.type)?.label }}</text>
            <wd-icon name="arrow-right" size="14px" color="#6b6878" />
          </view>
        </wd-picker>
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
        <text class="import-text">从 JSON 文件导入</text>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.edit-page {
  min-height: 100vh;
  background: #f5f5f5;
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
  color: #1a1a2e;
}

.form {
  margin: 24rpx 32rpx;
  background: #ffffff;
  border-radius: 16rpx;
  overflow: hidden;
  border: 1rpx solid rgba(0, 0, 0, 0.06);
}

.field {
  padding: 24rpx 28rpx;
  border-bottom: 1rpx solid rgba(0, 0, 0, 0.06);

  &:last-child { border-bottom: none; }
}

.field-label {
  display: block;
  font-size: 22rpx;
  color: #999;
  margin-bottom: 12rpx;
  letter-spacing: 1px;
}

.field-input {
  width: 100%;
  font-size: 28rpx;
  color: #1a1a2e;
  background: transparent;
  border: none;
  padding: 0;
}

.field-placeholder {
  color: #999;
}

.field-picker {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.field-picker-text {
  font-size: 28rpx;
  color: #1a1a2e;
}

.actions {
  padding: 0 32rpx;
  margin-top: 40rpx;
}

.save-btn {
  padding: 28rpx;
  // 实色主题色 + 渐变深色版，跟全站 play-cta 按钮一致
  background: linear-gradient(135deg, var(--zy-accent) 0%, color-mix(in srgb, var(--zy-accent) 80%, #000) 100%);
  border-radius: 14rpx;
  text-align: center;
  box-shadow: 0 4rpx 16rpx rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.25);
}

.save-text {
  font-size: 30rpx;
  font-weight: 700;
  color: #1a1a2e;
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
}

.import-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12rpx;
  padding: 24rpx;
  border-radius: 14rpx;
  border: 1rpx dashed rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.4);
}

.import-text {
  font-size: 28rpx;
  color: var(--zy-accent);
}
</style>
