<script setup lang="ts">
import type {INovelAdapter, NovelSourceHealth, NovelSourceRule} from '@zplayer/shared/novel';
/**
 * 小说书源管理
 *
 * 功能：
 *   - 全部书源列表（硬编码 + 内置规则 + 用户自定义规则），能力标签 + 健康检测
 *   - 自定义规则：删除 / 清空
 *   - 导入：粘贴 JSON 或从文件读取；自动识别 zplayer 规则与 so-novel 规则（convertSoNovelRule）
 *   - 导出：H5 下载 JSON 文件，其他端复制到剪贴板
 */
import {
  getAllNovelAdapters,
  
  novelDotClassFor,
  novelFormatRelativeTime,
  
  
  parseImportRules,
  summarizeNovelHealth,
  syncCustomRuleAdapters,
  useNovelSourceHealth,
  useNovelSourceHealthStore,
  useNovelSourceStore
} from '@zplayer/shared/novel'
import { scheduleDataSync } from '@/utils/webdav'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const sourceStore = useNovelSourceStore()
const healthStore = useNovelSourceHealthStore()
const { checkOne } = useNovelSourceHealth()
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

const adapters = ref<INovelAdapter[]>([])
const customRules = ref<NovelSourceRule[]>([])

function refresh() {
  adapters.value = getAllNovelAdapters()
  if (sourceStore.currentSourceKey && !adapters.value.some(a => a.key === sourceStore.currentSourceKey)) {
    sourceStore.setCurrentSourceKey('')
  }
  customRules.value = [...sourceStore.customRules]
}

onShow(() => refresh())

function ruleKeyOf(origin: string): string {
  return origin.replace(/^https?:\/\//, '').replace(/[./]/g, '_').replace(/_+$/, '')
}

const capLabels: Array<[keyof INovelAdapter['capabilities'], string]> = [
  ['search', '搜索'],
  ['detail', '详情'],
  ['read', '阅读'],
  ['rank', '排行'],
  ['category', '分类'],
]

function capTags(a: INovelAdapter): string[] {
  return capLabels.filter(([k]) => a.capabilities[k]).map(([, label]) => label)
}

const customOrigins = computed(() => new Set(customRules.value.map(r => r.origin)))

// ──── 当前书源（榜单 / 分类浏览数据源）────
/** 可手动切换的「当前书源」：榜单/分类浏览用，空 = 自动按序竞速 */
const currentSourceAdapters = computed(() => adapters.value.filter(a => a.capabilities.rank || a.capabilities.category))
function setCurrentSource(key: string) {
  sourceStore.setCurrentSourceKey(key)
  uni.showToast({ title: key ? '已切换当前书源' : '已切换为自动选择', icon: 'none' })
}
// ─── 健康检测 ────────────────────────────────────────────

const healthSheetVisible = ref(false)
const healthSheetSiteId = ref('')

const healthSheetTitle = computed(() => {
  const a = adapters.value.find(x => x.key === healthSheetSiteId.value)
  return a ? `${a.name} 健康状态` : '书源健康状态'
})

const healthSheetContent = computed<NovelSourceHealth | null>(() => {
  if (!healthSheetSiteId.value) return null
  return healthStore.results[healthSheetSiteId.value] || null
})

function onHealthDotTap(siteId: string) {
  healthSheetSiteId.value = siteId
  healthSheetVisible.value = true
}

async function onRefreshHealth() {
  if (!healthSheetSiteId.value) return
  await checkOne(healthSheetSiteId.value)
}

// ─── 导入 / 导出 ─────────────────────────────────────────

const importText = ref('')
const showImportSheet = ref(false)

/** 解析并导入；返回新增数量（0 = 全部已存在或格式不符） */
function doImportText(text: string): number {
  const rules = parseImportRules(text)
  if (!rules.length) return 0
  const n = sourceStore.importRules(JSON.stringify(rules))
  if (n > 0) {
    syncCustomRuleAdapters()
    scheduleDataSync()
    refresh()
  }
  return n
}

function notifyImport(n: number) {
  uni.showToast({
    title: n > 0 ? `导入 ${n} 条书源` : '无新书源（已存在或格式不符）',
    icon: n > 0 ? 'success' : 'none',
  })
}

function confirmPasteImport() {
  const text = importText.value.trim()
  if (!text) {
    uni.showToast({ title: '请粘贴 JSON 内容', icon: 'none' })
    return
  }
  try {
    notifyImport(doImportText(text))
  }
  catch {
    uni.showToast({ title: 'JSON 解析失败', icon: 'none' })
  }
  importText.value = ''
  showImportSheet.value = false
}

function importJson() {
  // #ifdef H5
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async (e: any) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      notifyImport(doImportText(await file.text()))
    }
    catch {
      uni.showToast({ title: 'JSON 格式错误', icon: 'none' })
    }
  }
  input.click()
  // #endif

  // #ifdef APP-VUE
  // APP 端文件读取受限，回退到粘贴导入
  showImportSheet.value = true
  // #endif

  // #ifndef H5 || APP-VUE
  showImportSheet.value = true
  // #endif
}

function exportRules() {
  const text = sourceStore.exportRules()
  if (!text.trim()) {
    uni.showToast({ title: '暂无自定义规则', icon: 'none' })
    return
  }
  // #ifdef H5
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `novel-sources-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
  uni.showToast({ title: '已导出 JSON 文件', icon: 'success' })
  // #endif

  // #ifndef H5
  uni.setClipboardData({
    data: text,
    success: () => uni.showToast({ title: '规则已复制到剪贴板', icon: 'success' }),
  })
  // #endif
}

// ─── 自定义规则管理 ──────────────────────────────────────

function removeRule(rule: NovelSourceRule) {
  uni.showModal({
    title: '确认删除',
    content: `删除「${rule.name}」？`,
    success: (res) => {
      if (res.confirm) {
        sourceStore.removeRule(rule.origin)
        syncCustomRuleAdapters()
        scheduleDataSync()
        refresh()
        uni.showToast({ title: '已删除', icon: 'success' })
      }
    },
  })
}

function clearAllRules() {
  if (!customRules.value.length) return
  uni.showModal({
    title: '确认清空',
    content: `清空全部 ${customRules.value.length} 条自定义规则？`,
    success: (res) => {
      if (res.confirm) {
        sourceStore.clearCustomRules()
        syncCustomRuleAdapters()
        scheduleDataSync()
        refresh()
        uni.showToast({ title: '已清空', icon: 'success' })
      }
    },
  })
}

function goBack() {
  uni.navigateBack()
}
</script>

<template>
  <view class="source-page">
    <!-- Header -->
    <view class="source-header" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="header-row">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
        </view>
        <text class="header-title">
          书源管理
        </text>
        <view class="header-action" @tap="exportRules">
          <wd-icon name="download" size="18px" color="var(--zy-accent)" />
          <text class="header-action-text">
            导出
          </text>
        </view>
      </view>
    </view>


    <!-- 当前书源（榜单 / 分类浏览数据源）-->
    <view class="section">
      <view class="section-bar">
        <text class="section-label">
          当前书源（榜单 / 分类）
        </text>
      </view>
      <scroll-view scroll-x class="current-scroll" :show-scrollbar="false">
        <view class="current-row">
          <view class="current-chip" :class="{ active: !sourceStore.currentSourceKey }" @tap="setCurrentSource('')">
            <text class="current-chip-name">
              自动
            </text>
          </view>
          <view
            v-for="a in currentSourceAdapters"
            :key="a.key"
            class="current-chip"
            :class="{ active: sourceStore.currentSourceKey === a.key }"
            @tap="setCurrentSource(a.key)"
          >
            <text class="current-chip-name">
              {{ a.name }}
            </text>
            <text v-if="sourceStore.currentSourceKey === a.key" class="current-chip-badge">
              当前
            </text>
          </view>
          <view v-if="!currentSourceAdapters.length" class="current-empty">
            <text class="current-empty-text">
              暂无榜单 / 分类书源，导入聚合插件后可用
            </text>
          </view>
        </view>
      </scroll-view>
    </view>
    <!-- 全部书源 -->
    <view class="section">
      <view class="section-bar">
        <text class="section-label">
          全部书源（{{ adapters.length }}）
        </text>
        <text class="section-hint">
          点按行查看健康状态
        </text>
      </view>

      <view v-if="adapters.length" class="source-list">
        <view
          v-for="a in adapters"
          :key="a.key"
          class="source-row"
          @tap="onHealthDotTap(a.key)"
        >
          <view class="health-dot" :class="novelDotClassFor(a.key, healthStore.results)" />
          <view class="source-info">
            <view class="source-name-row">
              <text class="source-name">
                {{ a.name }}
              </text>
              <text v-if="customOrigins.has(a.origin || '')" class="source-badge custom">
                自定义
              </text>
            </view>
            <text class="source-origin">
              {{ a.origin || a.key }}
            </text>
            <view class="cap-tags">
              <text v-for="tag in capTags(a)" :key="tag" class="cap-tag">
                {{ tag }}
              </text>
            </view>
          </view>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view v-else class="empty-area">
        <text class="empty-text">
          暂无书源
        </text>
      </view>
    </view>

    <!-- 自定义规则 -->
    <view v-if="customRules.length" class="section">
      <view class="section-bar">
        <text class="section-label">
          自定义规则（{{ customRules.length }}）
        </text>
        <view class="section-action" @tap="clearAllRules">
          <text class="section-action-text">
            清空全部
          </text>
        </view>
      </view>

      <view class="source-list">
        <view v-for="rule in customRules" :key="rule.origin" class="source-row">
          <view class="health-dot" :class="novelDotClassFor(ruleKeyOf(rule.origin), healthStore.results)" />
          <view class="source-info">
            <view class="source-name-row">
              <text class="source-name">
                {{ rule.name }}
              </text>
            </view>
            <text class="source-origin">
              {{ rule.origin }}
            </text>
          </view>
          <view class="row-del" @tap="removeRule(rule)">
            <text class="row-del-text">
              删除
            </text>
          </view>
        </view>
      </view>
    </view>

    <!-- 导入区 -->
    <view class="import-zone">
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
      <text class="import-hint">
        支持 zplayer 规则 JSON 与 so-novel 规则 JSON（自动转换）
      </text>
    </view>

    <!-- 粘贴导入 ActionSheet -->
    <wd-action-sheet v-model="showImportSheet" title="粘贴 JSON 导入" :close-on-click-action="true">
      <view class="paste-sheet">
        <textarea
          v-model="importText"
          class="paste-area"
          placeholder="粘贴书源 JSON 内容..."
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

    <!-- 健康详情 -->
    <wd-action-sheet v-model="healthSheetVisible" :title="healthSheetTitle">
      <view v-if="healthSheetContent" class="health-detail">
        <view v-if="healthSheetContent.status === 'healthy'" class="health-row health-ok">
          <text class="health-status">
            健康
          </text>
          <text class="health-metric">
            {{ summarizeNovelHealth(healthSheetContent) }}
          </text>
        </view>
        <view v-else-if="healthSheetContent.status === 'degraded'" class="health-row health-warn">
          <text class="health-status">
            部分能力异常
          </text>
          <view v-if="healthSheetContent.capabilities" class="health-caps">
            <text class="cap-item" :class="healthSheetContent.capabilities.connect === 'fail' ? 'cap-fail' : 'cap-ok'">
              连通 {{ healthSheetContent.capabilities.connect === 'fail' ? '✗' : '✓' }}
            </text>
            <text v-if="healthSheetContent.capabilities.search" class="cap-item" :class="healthSheetContent.capabilities.search === 'fail' ? 'cap-fail' : 'cap-ok'">
              搜索 {{ healthSheetContent.capabilities.search === 'fail' ? '✗' : '✓' }}
            </text>
          </view>
          <text v-if="healthSheetContent.error" class="health-error">
            {{ healthSheetContent.error }}
          </text>
        </view>
        <view v-else-if="healthSheetContent.status === 'unhealthy'" class="health-row health-bad">
          <text class="health-status">
            检测失败
          </text>
          <text class="health-error">
            {{ healthSheetContent.error }}
          </text>
        </view>
        <view class="health-time">
          检测于 {{ novelFormatRelativeTime(healthSheetContent.checkedAt) }}
        </view>
        <view class="health-actions" @tap="onRefreshHealth">
          <wd-button size="small" plain :loading="healthStore.isSiteChecking(healthSheetSiteId)">
            重新检测
          </wd-button>
        </view>
      </view>
      <view v-else class="health-empty">
        <text>未检测</text>
      </view>
    </wd-action-sheet>
  </view>
</template>

<style lang="scss" scoped>
.source-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

.source-header {
  background: var(--zy-bg);
  border-bottom: 1rpx solid var(--zy-border);
}

.header-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 12rpx 24rpx;
}

.back-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.header-title {
  flex: 1;
  font-size: 34rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.header-action {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 12rpx;
}

.header-action-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.section {
  margin: 24rpx 24rpx 0;
}

.section-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8rpx 8rpx 16rpx;
}

.section-label {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.section-hint {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.section-action {
  padding: 4rpx 12rpx;
}

.section-action-text {
  font-size: 24rpx;
  color: var(--zy-danger, #e5484d);
}

.source-list {
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 16rpx;
  overflow: hidden;
}

.source-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 22rpx 24rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child { border-bottom: none; }
}

.source-info {
  flex: 1;
  min-width: 0;
}

.source-name-row {
  display: flex;
  align-items: center;
  gap: 10rpx;
}

.source-name {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.source-badge {
  font-size: 18rpx;
  padding: 2rpx 10rpx;
  border-radius: 6rpx;
  background: var(--zy-accent);
  color: #fff;
  flex-shrink: 0;
}

.source-origin {
  display: block;
  margin-top: 4rpx;
  font-size: 22rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cap-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8rpx;
  margin-top: 8rpx;
}

.cap-tag {
  font-size: 18rpx;
  color: var(--zy-text-secondary);
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  border-radius: 6rpx;
  padding: 2rpx 10rpx;
}

.health-dot {
  width: 16rpx;
  height: 16rpx;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--zy-text-dim);
}

.health-dot.ok { background: #22c55e; }
.health-dot.fail { background: #ef4444; }
.health-dot.degraded { background: #f59e0b; }

.row-del {
  padding: 10rpx 14rpx;
}

.row-del-text {
  font-size: 24rpx;
  color: var(--zy-danger, #e5484d);
}

.empty-area {
  padding: 60rpx 0;
  text-align: center;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.import-zone {
  margin: 32rpx 24rpx;
}

.import-row {
  display: flex;
  gap: 16rpx;
}

.import-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10rpx;
  padding: 24rpx 0;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 14rpx;
}

.import-text {
  font-size: 26rpx;
  color: var(--zy-text);
}

.import-hint {
  display: block;
  margin-top: 16rpx;
  text-align: center;
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.paste-sheet {
  padding: 24rpx 32rpx;
}

.paste-area {
  width: 100%;
  min-height: 240rpx;
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
  padding: 16rpx;
  font-size: 26rpx;
  color: var(--zy-text);
  box-sizing: border-box;
}

.field-placeholder {
  color: var(--zy-text-dim);
}

.paste-confirm {
  margin-top: 20rpx;
  padding: 24rpx;
  background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
  border-radius: 12rpx;
  text-align: center;
}

.paste-confirm-text {
  font-size: 28rpx;
  font-weight: 600;
  color: #fff;
}

.health-detail {
  padding: 24rpx 32rpx 48rpx;
}

.health-row {
  display: flex;
  align-items: flex-start;
  gap: 16rpx;
  padding: 12rpx 0;
}

.health-status {
  flex-shrink: 0;
  font-size: 28rpx;
  font-weight: 600;
}

.health-ok .health-status { color: #22c55e; }
.health-warn .health-status { color: #f59e0b; }
.health-bad .health-status { color: #ef4444; }

.health-metric {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}

.health-caps {
  display: flex;
  flex-wrap: wrap;
  gap: 12rpx;
}

.cap-item {
  font-size: 24rpx;
}

.cap-ok { color: #22c55e; }
.cap-fail { color: #ef4444; }

.health-error {
  margin-top: 8rpx;
  font-size: 22rpx;
  color: var(--zy-text-dim);
  word-break: break-all;
}

.health-time {
  margin-top: 16rpx;
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.health-actions {
  margin-top: 24rpx;
}

.health-empty {
  padding: 40rpx 32rpx 60rpx;
  text-align: center;
  font-size: 26rpx;
  color: var(--zy-text-dim);
}
.current-scroll { white-space: nowrap; }
.current-row { display: flex; align-items: center; gap: 12rpx; padding: 4rpx 8rpx 12rpx; }
.current-chip {
  display: inline-flex;
  align-items: center;
  gap: 8rpx;
  padding: 10rpx 22rpx;
  border-radius: 999rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  flex-shrink: 0;
}
.current-chip.active {
  background: var(--zy-accent);
  border-color: var(--zy-accent);
}
.current-chip-name { font-size: 24rpx; color: var(--zy-text); }
.current-chip.active .current-chip-name { color: #fff; }
.current-chip-badge {
  font-size: 18rpx;
  padding: 2rpx 10rpx;
  border-radius: 999rpx;
  background: rgba(255, 255, 255, 0.28);
  color: #fff;
}
.current-empty { padding: 16rpx 8rpx; }
.current-empty-text { font-size: 24rpx; color: var(--zy-text-dim); }
</style>
