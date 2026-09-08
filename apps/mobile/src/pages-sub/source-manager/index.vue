<script setup lang="ts">
import type {ComicSourceHealth, ComicSourceRule} from '@zplayer/shared/comic';
import type {INovelAdapter, NovelSourceHealth, NovelSourceRule} from '@zplayer/shared/novel';
import { onShow } from '@dcloudio/uni-app'
import {
  comicDotClassFor,
  comicFormatRelativeTime,
  
  
  getAllComicAdapters,
  summarizeComicHealth,
  syncCustomRuleAdapters as syncComicRules,
  useComicSourceHealth,
  useComicSourceHealthStore,
  useComicSourceStore
} from '@zplayer/shared/comic'
import {
  useMusicPluginStore,
  useMusicStore,
} from '@zplayer/shared/music'
import {
  getAllNovelAdapters,
  
  novelDotClassFor,
  novelFormatRelativeTime,
  
  
  parseImportRules as parseNovelRules,
  summarizeNovelHealth,
  syncCustomRuleAdapters as syncNovelRules,
  useNovelSourceHealth,
  useNovelSourceHealthStore,
  useNovelSourceStore
} from '@zplayer/shared/novel'
import { useSettingStore, useSiteStore } from '@zplayer/shared/video'
/**
 * 源管理（4 类聚合）— 对齐 desktop SourceManager。
 *
 * 4 tab：
 *   - 视频源：CMS 站点（siteStore）
 *   - 小说源：规则书源（novelSource.customRules）+ 健康检测
 *   - 漫画源：规则漫画源（comicSource.customRules）+ 健康检测（核心新增，原本 mobile 无管理入口）
 *   - 音乐源：MusicFree 插件（musicPlugin.plugins）+ 启用/禁用/删除
 *
 * 视频源/小说源/音乐源 tab 内嵌核心管理（避免用户跳页），同时保留各自独立页（source-edit
 * /novel-source）的入口供高级操作（导出/批量/URL 导入等）。
 */
import { computed, ref, watch } from 'vue'
import { scheduleDataSync } from '@/utils/webdav'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '源管理', navigationStyle: 'custom' },
})

const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0
const activeTab = ref<'video' | 'novel' | 'comic' | 'music'>('video')

// ═══════════════════════════════════════════════════════════
// 视频源
// ═══════════════════════════════════════════════════════════

const siteStore = useSiteStore()
const settingStore = useSettingStore()

function switchSite(id: string) {
  siteStore.currentSiteId = id
  scheduleDataSync()
}

function goToSourceEdit(siteId?: string) {
  const params = siteId ? `?id=${siteId}` : ''
  uni.navigateTo({ url: `/pages-sub/source-edit/index${params}` })
}

// ═══════════════════════════════════════════════════════════
// 小说源
// ═══════════════════════════════════════════════════════════

const novelSource = useNovelSourceStore()
const novelHealthStore = useNovelSourceHealthStore()
const { checkOne: checkNovelOne } = useNovelSourceHealth()

const novelAdapters = ref<INovelAdapter[]>([])
const novelCustomRules = ref<NovelSourceRule[]>([])

function refreshNovel() {
  novelAdapters.value = getAllNovelAdapters()
  novelCustomRules.value = [...novelSource.customRules]
}

function novelCapTags(a: INovelAdapter): string[] {
  const c = a.capabilities
  return [
    c.search && '搜索',
    c.detail && '详情',
    c.read && '阅读',
    c.rank && '排行',
    c.category && '分类',
  ].filter(Boolean) as string[]
}

/** 规则源 key = origin 清洗（与 shared RuleBasedAdapter / RuleBasedComicAdapter 一致） */
function ruleKeyFromOrigin(origin: string): string {
  return origin
    .replace(/^https?:\/\//, '')
    .replace(/[./]/g, '_')
    .replace(/_+$/, '')
}

const novelCustomOrigins = computed(() => new Set(novelCustomRules.value.map(r => r.origin)))
const novelCustomKeys = computed(() => new Set(novelCustomRules.value.map(r => ruleKeyFromOrigin(r.origin))))

function novelKind(a: INovelAdapter): 'builtin-rule' | 'custom' {
  // INovelAdapter.origin 可选（规则 adapter 有，硬编码 adapter 没有），两种都比对
  if (a.origin) return novelCustomOrigins.value.has(a.origin) ? 'custom' : 'builtin-rule'
  return novelCustomKeys.value.has(a.key) ? 'custom' : 'builtin-rule'
}

const novelHealthSheetVisible = ref(false)
const novelHealthSheetSiteId = ref('')
const novelHealthContent = computed<NovelSourceHealth | null>(() =>
  novelHealthSheetSiteId.value ? novelHealthStore.results[novelHealthSheetSiteId.value] || null : null,
)
const novelHealthTitle = computed(() => {
  const a = novelAdapters.value.find(x => x.key === novelHealthSheetSiteId.value)
  return a ? `${a.name} 健康状态` : '书源健康状态'
})
function onNovelHealthTap(key: string) {
  novelHealthSheetSiteId.value = key
  novelHealthSheetVisible.value = true
}
async function refreshNovelHealth() {
  if (!novelHealthSheetSiteId.value) return
  await checkNovelOne(novelHealthSheetSiteId.value)
}

const showNovelImport = ref(false)
const novelImportText = ref('')

function doNovelImportText(text: string): number {
  const rules = parseNovelRules(text)
  if (!rules.length) return 0
  const n = novelSource.importRules(JSON.stringify(rules))
  if (n > 0) {
    syncNovelRules()
    scheduleDataSync()
    refreshNovel()
  }
  return n
}

function confirmNovelImport() {
  const text = novelImportText.value.trim()
  if (!text) {
    uni.showToast({ title: '请粘贴 JSON 内容', icon: 'none' })
    return
  }
  try {
    const n = doNovelImportText(text)
    uni.showToast({
      title: n > 0 ? `导入 ${n} 条书源` : '无新书源（已存在或格式不符）',
      icon: n > 0 ? 'success' : 'none',
    })
  }
  catch {
    uni.showToast({ title: 'JSON 解析失败', icon: 'none' })
  }
  novelImportText.value = ''
  showNovelImport.value = false
}

function importNovelJson() {
  // #ifdef H5
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async (e: any) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const n = doNovelImportText(await file.text())
      uni.showToast({ title: n > 0 ? `导入 ${n} 条` : '无新书源', icon: n > 0 ? 'success' : 'none' })
    }
    catch {
      uni.showToast({ title: 'JSON 格式错误', icon: 'none' })
    }
  }
  input.click()
  // #endif
  // #ifndef H5
  showNovelImport.value = true
  // #endif
}

function removeNovelRule(rule: NovelSourceRule) {
  uni.showModal({
    title: '确认删除',
    content: `删除「${rule.name}」？`,
    success: (res) => {
      if (res.confirm) {
        novelSource.removeRule(rule.origin)
        syncNovelRules()
        scheduleDataSync()
        refreshNovel()
        uni.showToast({ title: '已删除', icon: 'success' })
      }
    },
  })
}

function goToNovelSource() {
  uni.navigateTo({ url: '/pages-sub/novel-source/index' })
}

// ═══════════════════════════════════════════════════════════
// 漫画源
// ═══════════════════════════════════════════════════════════

const comicSource = useComicSourceStore()
const comicHealthStore = useComicSourceHealthStore()
const { checkOne: checkComicOne } = useComicSourceHealth()

// ComicSiteDescriptor 类型（capabilities: search/detail/read/home/rank/category）
type ComicAdapterLike = ReturnType<typeof getAllComicAdapters>[number]

const comicAdapters = ref<ComicAdapterLike[]>([])
const comicCustomRules = ref<ComicSourceRule[]>([])

function refreshComic() {
  comicAdapters.value = getAllComicAdapters()
  comicCustomRules.value = [...comicSource.customRules]
}

function comicCapTags(a: ComicAdapterLike): string[] {
  const c = a.capabilities
  return [
    c.search && '搜索',
    c.detail && '详情',
    c.read && '阅读',
    c.home && '首页',
    c.rank && '排行',
    c.category && '分类',
  ].filter(Boolean) as string[]
}

const comicCustomKeys = computed(() => new Set(comicCustomRules.value.map(r => ruleKeyFromOrigin(r.origin))))

function comicKind(a: ComicAdapterLike): 'builtin-rule' | 'custom' {
  // IComicAdapter 无 origin 字段，用 adapter.key（RuleBasedComicAdapter.key = ruleKeyFromOrigin(origin)）比对
  return comicCustomKeys.value.has(a.key) ? 'custom' : 'builtin-rule'
}

const comicHealthSheetVisible = ref(false)
const comicHealthSheetSiteId = ref('')
const comicHealthContent = computed<ComicSourceHealth | null>(() =>
  comicHealthSheetSiteId.value ? comicHealthStore.results[comicHealthSheetSiteId.value] || null : null,
)
const comicHealthTitle = computed(() => {
  const a = comicAdapters.value.find(x => x.key === comicHealthSheetSiteId.value)
  return a ? `${a.name} 健康状态` : '漫画源健康状态'
})
function onComicHealthTap(key: string) {
  comicHealthSheetSiteId.value = key
  comicHealthSheetVisible.value = true
}
async function refreshComicHealth() {
  if (!comicHealthSheetSiteId.value) return
  await checkComicOne(comicHealthSheetSiteId.value)
}

const showComicImport = ref(false)
const comicImportText = ref('')

function doComicImportText(text: string): number {
  // 先验证语法（区分「JSON 解析失败」和「无新增」），去重交给 store.importRules
  try {
    const parsed = JSON.parse(text)
    if (!Array.isArray(parsed) && parsed !== Object(parsed)) return -1
  }
  catch {
    return -1
  }
  const n = comicSource.importRules(text)
  if (n > 0) {
    syncComicRules()
    scheduleDataSync()
    refreshComic()
  }
  return n
}

function confirmComicImport() {
  const text = comicImportText.value.trim()
  if (!text) {
    uni.showToast({ title: '请粘贴 JSON 内容', icon: 'none' })
    return
  }
  const n = doComicImportText(text)
  if (n < 0) {
    uni.showToast({ title: 'JSON 解析失败', icon: 'none' })
  }
  else {
    uni.showToast({
      title: n > 0 ? `导入 ${n} 条漫画源` : '无新源（已存在或格式不符）',
      icon: n > 0 ? 'success' : 'none',
    })
  }
  comicImportText.value = ''
  showComicImport.value = false
}

function importComicJson() {
  // #ifdef H5
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async (e: any) => {
    const file = e.target.files?.[0]
    if (!file) return
    const n = doComicImportText(await file.text())
    if (n < 0) uni.showToast({ title: 'JSON 格式错误', icon: 'none' })
    else uni.showToast({ title: n > 0 ? `导入 ${n} 条` : '无新源', icon: n > 0 ? 'success' : 'none' })
  }
  input.click()
  // #endif
  // #ifndef H5
  showComicImport.value = true
  // #endif
}

function removeComicRule(rule: ComicSourceRule) {
  uni.showModal({
    title: '确认删除',
    content: `删除「${rule.name}」？`,
    success: (res) => {
      if (res.confirm) {
        comicSource.removeRule(rule.origin)
        syncComicRules()
        scheduleDataSync()
        refreshComic()
        uni.showToast({ title: '已删除', icon: 'success' })
      }
    },
  })
}

// ═══════════════════════════════════════════════════════════
// 音乐源（插件）
// ═══════════════════════════════════════════════════════════

const musicPluginStore = useMusicPluginStore()
const musicStore = useMusicStore()

function togglePlugin(plugin: { hash: string, enabled: boolean }) {
  musicPluginStore.setPluginEnabled(plugin.hash, !plugin.enabled)
}

function deletePlugin(plugin: { hash: string, platform: string }) {
  const playing = musicStore.currentSong?.source === plugin.platform
  uni.showModal({
    title: '删除插件',
    content: playing
      ? `插件「${plugin.platform}」正在播放，删除后切换下一首将无法获取播放地址，仍要删除？`
      : `确定删除插件「${plugin.platform}」？`,
    success(res) {
      if (res.confirm) musicPluginStore.uninstallPlugin(plugin.hash)
    },
  })
}

// ═══════════════════════════════════════════════════════════
// Lifecycle
// ═══════════════════════════════════════════════════════════

onShow(() => {
  // 各分类注册表会在 navigateBack 后变化，每次 onShow 重新拉一次
  refreshNovel()
  refreshComic()
})

// 切 tab 时关闭所有弹层（健康详情 / 导入），避免残留
watch(activeTab, () => {
  novelHealthSheetVisible.value = false
  comicHealthSheetVisible.value = false
  showNovelImport.value = false
  showComicImport.value = false
})

function goBack() {
  uni.navigateBack()
}
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="nav-bar">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="nav-title">
        源管理
      </text>
      <view class="nav-placeholder" />
    </view>

    <wd-tabs
      v-model="activeTab"
      sticky
      :sticky-offset="statusBarHeight + 44"
      swipeable
      animated
      auto-line-width
      :color="settingStore.currentThemeColor.primary"
      inactive-color="var(--zy-text-secondary)"
    >
      <!-- ═══ 视频源 ═══ -->
      <wd-tab title="视频" name="video">
        <view class="tab-pane">
          <view class="pane-bar">
            <text class="pane-label">
              已配置 {{ siteStore.sites.length }} 个视频源
            </text>
            <view class="pane-actions">
              <view class="pane-btn" @tap="goToSourceEdit()">
                <wd-icon name="add" size="14px" :color="settingStore.currentThemeColor.primary" />
                <text class="pane-btn-text">
                  添加
                </text>
              </view>
            </view>
          </view>

          <view v-if="siteStore.sites.length" class="row-list">
            <view
              v-for="site in siteStore.sites"
              :key="site.id"
              class="row-item"
              @tap="switchSite(site.id)"
            >
              <view class="row-indicator" :class="{ on: site.id === siteStore.currentSiteId }" />
              <view class="row-main">
                <text class="row-name">
                  {{ site.name }}
                </text>
                <text class="row-meta">
                  {{ site.type }} · {{ site.url }}
                </text>
              </view>
              <view class="row-arrow" @tap.stop="goToSourceEdit(site.id)">
                <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
              </view>
            </view>
          </view>
          <view v-else class="empty-area">
            <text class="empty-text">
              暂无视频源，请通过「聚合插件」导入
            </text>
          </view>
        </view>
      </wd-tab>

      <!-- ═══ 小说源 ═══ -->
      <wd-tab title="小说" name="novel">
        <view class="tab-pane">
          <view class="pane-bar">
            <text class="pane-label">
              共 {{ novelAdapters.length }} 个书源（自定义 {{ novelCustomRules.length }}）
            </text>
            <view class="pane-actions">
              <view class="pane-btn" @tap="importNovelJson">
                <wd-icon name="upload" size="14px" :color="settingStore.currentThemeColor.primary" />
                <text class="pane-btn-text">
                  导入
                </text>
              </view>
              <view class="pane-btn" @tap="goToNovelSource">
                <wd-icon name="setting" size="14px" :color="settingStore.currentThemeColor.primary" />
                <text class="pane-btn-text">
                  详细
                </text>
              </view>
            </view>
          </view>

          <view v-if="novelAdapters.length" class="row-list">
            <view
              v-for="a in novelAdapters"
              :key="a.key"
              class="row-item"
              @tap="onNovelHealthTap(a.key)"
            >
              <view
                class="health-dot"
                :class="novelDotClassFor(a.key, novelHealthStore.results)"
              />
              <view class="row-main">
                <view class="row-name-line">
                  <text class="row-name">
                    {{ a.name }}
                  </text>
                  <text v-if="novelKind(a) === 'custom'" class="row-tag tag-custom">
                    自定义
                  </text>
                  <text v-else class="row-tag tag-builtin">
                    规则
                  </text>
                </view>
                <text class="row-meta">
                  {{ novelCapTags(a).join(' · ') || '无能力' }}
                </text>
              </view>
            </view>
          </view>
          <view v-else class="empty-area">
            <text class="empty-text">
              暂无书源，请通过「聚合插件」或导入 JSON 添加
            </text>
          </view>
        </view>
      </wd-tab>

      <!-- ═══ 漫画源 ═══ -->
      <wd-tab title="漫画" name="comic">
        <view class="tab-pane">
          <view class="pane-bar">
            <text class="pane-label">
              共 {{ comicAdapters.length }} 个漫画源（自定义 {{ comicCustomRules.length }}）
            </text>
            <view class="pane-actions">
              <view class="pane-btn" @tap="importComicJson">
                <wd-icon name="upload" size="14px" :color="settingStore.currentThemeColor.primary" />
                <text class="pane-btn-text">
                  导入
                </text>
              </view>
            </view>
          </view>

          <view v-if="comicAdapters.length" class="row-list">
            <view
              v-for="a in comicAdapters"
              :key="a.key"
              class="row-item"
              @tap="onComicHealthTap(a.key)"
            >
              <view
                class="health-dot"
                :class="comicDotClassFor(a.key, comicHealthStore.results)"
              />
              <view class="row-main">
                <view class="row-name-line">
                  <text class="row-name">
                    {{ a.name }}
                  </text>
                  <text v-if="comicKind(a) === 'custom'" class="row-tag tag-custom">
                    自定义
                  </text>
                  <text v-else class="row-tag tag-builtin">
                    规则
                  </text>
                </view>
                <text class="row-meta">
                  {{ comicCapTags(a).join(' · ') || '无能力' }}
                </text>
              </view>
            </view>
          </view>
          <view v-else class="empty-area">
            <text class="empty-text">
              暂无漫画源，请通过「聚合插件」或导入 JSON 添加
            </text>
          </view>
        </view>
      </wd-tab>

      <!-- ═══ 音乐源 ═══ -->
      <wd-tab title="音乐" name="music">
        <view class="tab-pane">
          <view class="pane-bar">
            <text class="pane-label">
              已安装 {{ musicPluginStore.plugins.length }} 个插件
            </text>
          </view>

          <view v-if="musicPluginStore.plugins.length" class="row-list">
            <view
              v-for="p in musicPluginStore.sortedPlugins"
              :key="p.hash"
              class="row-item"
            >
              <view class="row-main">
                <view class="row-name-line">
                  <text class="row-name">
                    {{ p.name || p.platform }}
                  </text>
                  <text class="row-tag tag-plugin">
                    插件
                  </text>
                </view>
                <text class="row-meta">
                  v{{ p.version || '0.0.0' }}
                </text>
              </view>
              <view class="row-actions">
                <wd-switch
                  :model-value="p.enabled"
                  size="small"
                  @update:model-value="togglePlugin(p)"
                />
                <view class="row-arrow" @tap="deletePlugin(p)">
                  <wd-icon name="delete" size="16px" color="var(--zy-danger, #e5484d)" />
                </view>
              </view>
            </view>
          </view>
          <view v-else class="empty-area">
            <text class="empty-text">
              暂无音乐插件，拉取聚合插件后会自动安装
            </text>
          </view>
        </view>
      </wd-tab>
    </wd-tabs>

    <!-- 小说健康详情 -->
    <wd-action-sheet v-model="novelHealthSheetVisible" :title="novelHealthTitle">
      <view v-if="novelHealthContent" class="health-detail">
        <view v-if="novelHealthContent.status === 'healthy'" class="health-row health-ok">
          <text class="health-status">
            健康
          </text>
          <text class="health-metric">
            {{ summarizeNovelHealth(novelHealthContent) }}
          </text>
        </view>
        <view v-else-if="novelHealthContent.status === 'degraded'" class="health-row health-warn">
          <text class="health-status">
            部分能力异常
          </text>
          <text v-if="novelHealthContent.error" class="health-error">
            {{ novelHealthContent.error }}
          </text>
        </view>
        <view v-else-if="novelHealthContent.status === 'unhealthy'" class="health-row health-bad">
          <text class="health-status">
            检测失败
          </text>
          <text class="health-error">
            {{ novelHealthContent.error }}
          </text>
        </view>
        <view class="health-time">
          检测于 {{ novelFormatRelativeTime(novelHealthContent.checkedAt) }}
        </view>
        <view class="health-actions" @tap="refreshNovelHealth">
          <wd-button size="small" plain :loading="novelHealthStore.isSiteChecking(novelHealthSheetSiteId)">
            重新检测
          </wd-button>
        </view>
      </view>
      <view v-else class="health-empty">
        <text>未检测</text>
      </view>
    </wd-action-sheet>

    <!-- 漫画健康详情 -->
    <wd-action-sheet v-model="comicHealthSheetVisible" :title="comicHealthTitle">
      <view v-if="comicHealthContent" class="health-detail">
        <view v-if="comicHealthContent.status === 'healthy'" class="health-row health-ok">
          <text class="health-status">
            健康
          </text>
          <text class="health-metric">
            {{ summarizeComicHealth(comicHealthContent) }}
          </text>
        </view>
        <view v-else-if="comicHealthContent.status === 'degraded'" class="health-row health-warn">
          <text class="health-status">
            部分能力异常
          </text>
          <text v-if="comicHealthContent.error" class="health-error">
            {{ comicHealthContent.error }}
          </text>
        </view>
        <view v-else-if="comicHealthContent.status === 'unhealthy'" class="health-row health-bad">
          <text class="health-status">
            检测失败
          </text>
          <text class="health-error">
            {{ comicHealthContent.error }}
          </text>
        </view>
        <view class="health-time">
          检测于 {{ comicFormatRelativeTime(comicHealthContent.checkedAt) }}
        </view>
        <view class="health-actions" @tap="refreshComicHealth">
          <wd-button size="small" plain :loading="comicHealthStore.isSiteChecking(comicHealthSheetSiteId)">
            重新检测
          </wd-button>
        </view>
      </view>
      <view v-else class="health-empty">
        <text>未检测</text>
      </view>
    </wd-action-sheet>

    <!-- 小说粘贴导入弹层 -->
    <wd-action-sheet v-model="showNovelImport" title="粘贴书源 JSON">
      <view class="import-sheet">
        <textarea
          v-model="novelImportText"
          placeholder="[{&quot;name&quot;:&quot;...&quot;,&quot;origin&quot;:&quot;https://...&quot;,&quot;search&quot;:{...}}]"
          :maxlength="-1"
          :auto-height="true"
          class="import-area"
        />
        <wd-button type="primary" block @click="confirmNovelImport">
          导入
        </wd-button>
      </view>
    </wd-action-sheet>

    <!-- 漫画粘贴导入弹层 -->
    <wd-action-sheet v-model="showComicImport" title="粘贴漫画源 JSON">
      <view class="import-sheet">
        <textarea
          v-model="comicImportText"
          placeholder="[{&quot;name&quot;:&quot;...&quot;,&quot;origin&quot;:&quot;https://...&quot;,&quot;search&quot;:{...}}]"
          :maxlength="-1"
          :auto-height="true"
          class="import-area"
        />
        <wd-button type="primary" block @click="confirmComicImport">
          导入
        </wd-button>
      </view>
    </wd-action-sheet>
  </view>
</template>

<style lang="scss" scoped>
.page {
  box-sizing: border-box;
  width: 100%;
  min-height: 100vh;
  background: var(--zy-bg);
}
.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 16rpx;
}
.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}
.nav-title {
  flex: 1;
  text-align: center;
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
}
.nav-placeholder {
  width: 72rpx;
}

.tab-pane {
  padding: 16rpx 24rpx 40rpx;
  /* 掐断 pane 内容（nowrap URL 等长文本）的 intrinsic 宽度传导：
     wd-tabs animated 轨道是 shrink-to-fit，min-content 一旦超视口就把整个轨道撑破横向溢出 */
  contain: inline-size;
}
.pane-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16rpx 0;
}
.pane-label {
  flex: 1;
  min-width: 0;
  margin-right: 16rpx;
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pane-actions {
  display: flex;
  align-items: center;
  gap: 16rpx;
  flex-shrink: 0;
}
.pane-btn {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 16rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;
}
.pane-btn-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.row-list {
  display: flex;
  flex-direction: column;
  gap: 12rpx;
  margin-top: 8rpx;
}
.row-item {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 16rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 16rpx;

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.06);
  }
}
.row-indicator {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  background: var(--zy-text-dim);
  flex-shrink: 0;

  &.on {
    background: var(--zy-accent);
    box-shadow: 0 0 12rpx rgba(var(--zy-accent-rgb), 0.4);
  }
}
.row-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
  min-width: 0;
}
.row-name-line {
  display: flex;
  align-items: center;
  gap: 8rpx;
  min-width: 0;
}
.row-name {
  display: block;
  min-width: 0;
  font-size: 28rpx;
  font-weight: 500;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-name-line .row-name {
  flex: 1;
}
.row-meta {
  min-width: 0;
  font-size: 22rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-tag {
  font-size: 18rpx;
  padding: 2rpx 10rpx;
  border-radius: 6rpx;
  flex-shrink: 0;
}
.tag-builtin {
  color: var(--zy-text-secondary);
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
}
.tag-custom {
  color: #fff;
  background: var(--zy-accent);
}
.tag-plugin {
  color: var(--zy-text-secondary);
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
}
.row-actions {
  display: flex;
  align-items: center;
  gap: 8rpx;
}
.row-arrow {
  width: 48rpx;
  height: 48rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
  padding: 80rpx 0;
  text-align: center;
}
.empty-text {
  font-size: 28rpx;
  color: var(--zy-text-dim);
}

.health-dot {
  width: 16rpx;
  height: 16rpx;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--zy-text-dim);
  transition: background-color 0.2s;
}
.dot-healthy {
  background: #4caf50;
}
.dot-degraded {
  background: #ffa726;
}
.dot-unhealthy {
  background: #f44336;
}
.dot-unknown {
  background: var(--zy-text-dim);
}

/* 健康详情弹层（与 novel-source 一致） */
.health-detail {
  padding: 24rpx 32rpx 32rpx;
}
.health-row {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  padding: 16rpx 0;
}
.health-ok .health-status { color: #4caf50; font-size: 28rpx; font-weight: 600; }
.health-ok .health-metric { font-size: 24rpx; color: var(--zy-text-secondary); }
.health-warn .health-status { color: #ffa726; font-size: 28rpx; font-weight: 600; }
.health-warn .health-error { font-size: 22rpx; color: var(--zy-text-dim); }
.health-bad .health-status { color: #f44336; font-size: 28rpx; font-weight: 600; }
.health-bad .health-error { font-size: 22rpx; color: var(--zy-text-dim); }
.health-time {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  margin-top: 8rpx;
}
.health-actions {
  margin-top: 16rpx;
}
.health-empty {
  padding: 40rpx;
  text-align: center;
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

/* 粘贴导入弹层 */
.import-sheet {
  padding: 24rpx 24rpx 32rpx;
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.import-area {
  width: 100%;
  min-height: 240rpx;
  padding: 16rpx;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  border: 1rpx solid var(--zy-border);
  font-size: 22rpx;
  color: var(--zy-text);
  box-sizing: border-box;
}
</style>
