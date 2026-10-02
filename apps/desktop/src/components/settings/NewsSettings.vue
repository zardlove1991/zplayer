<!-- 新闻 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { reactive, ref } from 'vue'
import { NButton, NInput, NRadioButton, NRadioGroup, NSwitch, NTag, useMessage } from 'naive-ui'
import {
  HOTLIST_CHANNELS, NewsClientError, fetchFeed, fetchHotlist, normalizeNewsBaseUrl, useNewsStore,
} from '@zplayer/shared/news'
import type { RssFeedConfig } from '@zplayer/shared/news'

defineOptions({ name: 'NewsSettings' })

const message = useMessage()

// === 新闻：60s 热榜服务 / 频道开关 / RSS 订阅管理 ===
const newsStore = useNewsStore()
const newsBaseURL = ref(newsStore.hotlistBaseURL)
const newsTesting = ref(false)
const newsTestHint = ref('')
const newsFeedForm = reactive({ name: '', url: '' })
const newsFeedHints = ref<Record<string, string>>({})
const newsFeedTestingId = ref('')
const newsRemoveArmed = ref('')
let newsRemoveArmTimer: ReturnType<typeof setTimeout> | null = null

function saveNewsHotlistConfig() {
  try {
    const base = normalizeNewsBaseUrl(newsBaseURL.value)
    newsBaseURL.value = base
    newsStore.setHotlistBaseURL(base)
    message.success('热榜服务地址已保存')
  }
  catch (err) {
    message.error(err instanceof NewsClientError ? err.message : '服务地址无效')
  }
}

async function testNewsHotlist() {
  if (newsTesting.value) return
  newsTesting.value = true
  newsTestHint.value = ''
  try {
    const base = normalizeNewsBaseUrl(newsBaseURL.value)
    const { daily } = await fetchHotlist('60s', base)
    newsTestHint.value = `连接成功，日报日期：${daily?.date || '未知'}`
  }
  catch (err) {
    const msg = err instanceof NewsClientError ? err.message : '连接失败，请检查服务地址'
    newsTestHint.value = `连接失败：${msg}`
  }
  finally {
    newsTesting.value = false
  }
}

function resetNewsHotlist() {
  newsStore.resetHotlistBaseURL()
  newsBaseURL.value = newsStore.hotlistBaseURL
  newsTestHint.value = ''
  message.success('已恢复默认公共实例')
}

function addNewsFeed() {
  if (!newsFeedForm.url.trim()) {
    message.error('请填写订阅地址')
    return
  }
  // 入库前格式预检：错误当场反馈，而不是等到「测试」或进新闻页才暴露
  try {
    const u = new URL(newsFeedForm.url.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol')
  }
  catch {
    message.error('订阅地址无效（需 http/https 完整 URL）')
    return
  }
  const feed = newsStore.addFeed({ name: newsFeedForm.name, url: newsFeedForm.url })
  newsFeedForm.name = ''
  newsFeedForm.url = ''
  message.success(`已添加订阅「${feed.name}」`)
}

async function testNewsFeed(feed: RssFeedConfig) {
  if (newsFeedTestingId.value) return
  newsFeedTestingId.value = feed.id
  try {
    const rows = await fetchFeed(feed)
    newsFeedHints.value = { ...newsFeedHints.value, [feed.id]: `连接成功（返回 ${rows.length} 条）` }
  }
  catch (err) {
    const msg = err instanceof NewsClientError ? err.message : '连接失败'
    newsFeedHints.value = { ...newsFeedHints.value, [feed.id]: `连接失败：${msg}` }
  }
  finally {
    newsFeedTestingId.value = ''
  }
}

function onRemoveNewsFeed(id: string) {
  if (newsRemoveArmTimer) clearTimeout(newsRemoveArmTimer)
  if (newsRemoveArmed.value === id) {
    newsRemoveArmed.value = ''
    newsStore.removeFeed(id)
    const hints = { ...newsFeedHints.value }
    delete hints[id]
    newsFeedHints.value = hints
    message.success('订阅已删除')
    return
  }
  // 两段式确认（同磁力搜索源删除）
  newsRemoveArmed.value = id
  newsRemoveArmTimer = setTimeout(() => {
    newsRemoveArmed.value = ''
  }, 3000)
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">新闻</h2>

    <section class="setting-section">
      <h3 class="section-title">阅读方式</h3>
      <div class="set-row">
        <span class="set-text">点击新闻条目时</span>
        <n-radio-group
          size="small"
          :value="newsStore.readerMode"
          @update:value="v => newsStore.setReaderMode(v)"
        >
          <n-radio-button value="internal">应用内阅读</n-radio-button>
          <n-radio-button value="external">系统浏览器</n-radio-button>
        </n-radio-group>
      </div>
      <div class="set-hint">应用内阅读在独立窗口打开文章页；条目旁的 ↗ 按钮始终用系统浏览器打开。选择立即生效。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">热榜服务（60s API）</h3>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">服务地址</label>
          <n-input
            v-model:value="newsBaseURL"
            placeholder="https://60s.viki.moe（或自部署实例地址）"
            @blur="newsBaseURL = newsBaseURL.trim()"
          />
        </div>
        <div class="form-actions">
          <n-button type="primary" @click="saveNewsHotlistConfig">保存</n-button>
          <n-button :loading="newsTesting" @click="testNewsHotlist">测试连接</n-button>
          <n-button quaternary @click="resetNewsHotlist">恢复默认</n-button>
        </div>
      </div>
      <div v-if="newsTestHint" class="set-hint news-hint" :class="{ 'news-hint--bad': newsTestHint.startsWith('连接失败') }">
        {{ newsTestHint }}
      </div>
      <div class="set-hint">默认使用 60s API 公共实例（开源项目，MIT 协议）；服务有分钟级限流，客户端已做 3 分钟节流。可自部署（docker run -d -p 4399:4399 vikiboss/60s）后替换地址。</div>

      <h3 class="section-title">热榜频道</h3>
      <div v-for="ch in HOTLIST_CHANNELS" :key="ch.id" class="set-row">
        <span class="set-text">{{ ch.name }}</span>
        <n-switch
          size="small"
          :value="!newsStore.disabledChannels.includes(ch.id)"
          @update:value="v => newsStore.toggleChannel(ch.id, !v)"
        />
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">添加 RSS 订阅</h3>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">名称（可选）</label>
          <n-input v-model:value="newsFeedForm.name" placeholder="我的信息源" />
        </div>
        <div class="form-row">
          <label class="form-label">订阅地址（RSS 2.0 / Atom）</label>
          <n-input
            v-model:value="newsFeedForm.url"
            placeholder="https://example.com/feed"
            @blur="newsFeedForm.url = newsFeedForm.url.trim()"
          />
        </div>
        <div class="form-actions">
          <n-button type="primary" @click="addNewsFeed">添加订阅</n-button>
        </div>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">订阅管理（{{ newsStore.feeds.length }}）</h3>
      <div v-for="feed in newsStore.feeds" :key="feed.id" class="magnet-source-row">
        <div class="magnet-source-info">
          <div class="magnet-source-name">
            {{ feed.name }}
            <n-tag v-if="feed.builtIn" size="tiny" round :bordered="false">内置</n-tag>
          </div>
          <div class="magnet-source-url" :title="feed.url">{{ feed.url }}</div>
          <div v-if="newsFeedHints[feed.id]" class="magnet-source-hint" :class="{ 'magnet-source-hint--bad': newsFeedHints[feed.id]?.startsWith('连接失败') }">
            {{ newsFeedHints[feed.id] }}
          </div>
        </div>
        <div class="magnet-source-actions">
          <n-switch size="small" :value="feed.enabled" @update:value="v => newsStore.toggleFeed(feed.id, v)" />
          <n-button size="tiny" :loading="newsFeedTestingId === feed.id" @click="testNewsFeed(feed)">测试</n-button>
          <n-button v-if="!feed.builtIn" size="tiny" quaternary type="error" @click="onRemoveNewsFeed(feed.id)">
            {{ newsRemoveArmed === feed.id ? '确认删除' : '删除' }}
          </n-button>
        </div>
      </div>
      <div class="set-hint">内置预设为媒体官方公开订阅地址（实测可用且更新中），只可停用不可删；订阅配置仅存本机、不进云同步。</div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.webdav-form { display: flex; flex-direction: column; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.form-actions { display: flex; gap: 12px; margin-top: 4px; }

.news-hint { margin-top: 6px; }
.news-hint--bad { color: var(--danger); }

.magnet-source-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.magnet-source-row:last-of-type { border-bottom: none; }
.magnet-source-info { flex: 1; min-width: 0; }
.magnet-source-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.magnet-source-url {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-muted);
  font-family: var(--font-mono, monospace);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.magnet-source-hint {
  margin-top: 4px;
  font-size: 12px;
  color: var(--success);
}
.magnet-source-hint--bad { color: var(--danger); }
.magnet-source-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
