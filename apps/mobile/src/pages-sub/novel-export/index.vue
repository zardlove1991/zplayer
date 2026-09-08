<script setup lang="ts">
import type { NovelExportRecord } from '@zplayer/shared/novel'
/**
 * 小说导出记录
 *
 * 每次「导出 TXT」成功后写入一条记录（参考视频缓存 my-video-cache 管理页）：
 *   - 书名 / 来源 / 时间 / 文件名 / 保存路径 / 大小 / 章节成功失败
 *   - 支持复制路径、删除单条、清空全部
 */
import { formatNovelExportBytes, NOVEL_EXPORT_FORMAT_LABELS, NOVEL_EXPORT_KIND_LABELS, novelFormatRecordTime, useNovelExportStore } from '@zplayer/shared/novel'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const exportStore = useNovelExportStore()
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

function copyPath(record: NovelExportRecord) {
  if (!record.savedPath) {
    uni.showToast({ title: '该记录没有保存路径', icon: 'none' })
    return
  }
  uni.setClipboardData({
    data: record.savedPath,
    success: () => uni.showToast({ title: '路径已复制', icon: 'success' }),
    fail: () => uni.showToast({ title: '复制失败，请手动复制', icon: 'none' }),
  })
}

function removeOne(record: NovelExportRecord) {
  exportStore.removeRecord(record.id)
  uni.showToast({ title: '已删除', icon: 'none' })
}

function clearAll() {
  if (!exportStore.count) return
  uni.showModal({
    title: '清空导出记录',
    content: `确定删除全部 ${  exportStore.count  } 条导出记录吗？（不会删除已导出的文件）`,
    success: (res) => {
      if (res.confirm) exportStore.clearRecords()
    },
  })
}

function goBack() {
  uni.navigateBack()
}
</script>

<template>
  <view class="export-page">
    <!-- Header -->
    <view class="export-header" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="header-row">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
        </view>
        <text class="header-title">
          导出记录
        </text>
        <view v-if="exportStore.count" class="header-action" @tap="clearAll">
          <text class="header-action-text">
            清空
          </text>
        </view>
        <view v-else class="header-action-placeholder" />
      </view>
    </view>

    <!-- 记录列表 -->
    <view class="section">
      <view class="section-bar">
        <text class="section-label">
          共 {{ exportStore.count }} 条导出记录
        </text>
        <text class="section-hint">
          最长保留 100 条
        </text>
      </view>

      <view v-if="exportStore.sortedRecords.length" class="record-list">
        <view v-for="record in exportStore.sortedRecords" :key="record.id" class="record-row">
          <view class="record-main">
            <view class="record-title-row">
              <text class="record-title">
                {{ record.title }}
              </text>
              <text class="record-kind">
                {{ NOVEL_EXPORT_FORMAT_LABELS[record.format || 'txt'] }}{{ record.encoding === 'gbk' ? '(GBK)' : '' }}
              </text>
              <text class="record-kind">
                {{ NOVEL_EXPORT_KIND_LABELS[record.kind] }}
              </text>
            </view>
            <text class="record-meta">
              {{ record.sourceName }} 路 {{ novelFormatRecordTime(record.createdAt) }}
            </text>
            <text class="record-file">
              {{ record.fileName }}（{{ formatNovelExportBytes(record.bytes) }}）
            </text>
            <text v-if="record.savedPath" class="record-path">
              {{ record.savedPath }}
            </text>
            <view class="record-chapters">
              <text class="record-chapter-ok">
                成功 {{ record.chapterExported }}/{{ record.chapterTotal }}
              </text>
              <text v-if="record.chapterFailed" class="record-chapter-fail">
                失败 {{ record.chapterFailed }}
              </text>
            </view>
            <text v-if="record.note" class="record-note">
              {{ record.note }}
            </text>
          </view>
          <view class="record-actions">
            <view v-if="record.savedPath" class="record-action" @tap="copyPath(record)">
              <text class="record-action-text">
                复制路径
              </text>
            </view>
            <view class="record-action record-action-del" @tap="removeOne(record)">
              <text class="record-action-text">
                删除
              </text>
            </view>
          </view>
        </view>
      </view>

      <view v-else class="empty-area">
        <text class="empty-text">
          还没有导出记录
        </text>
        <text class="empty-sub">
          在书籍详情页导出 TXT / EPUB / HTML 后会记录在这里
        </text>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.export-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

.export-header {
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
  padding: 8rpx 12rpx;
}

.header-action-text {
  font-size: 26rpx;
  color: var(--zy-danger, #e5484d);
}

.header-action-placeholder {
  width: 80rpx;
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

.record-list {
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 16rpx;
  overflow: hidden;
}

.record-row {
  display: flex;
  align-items: flex-start;
  gap: 12rpx;
  padding: 22rpx 24rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child { border-bottom: none; }
}

.record-main {
  flex: 1;
  min-width: 0;
}

.record-title-row {
  display: flex;
  align-items: center;
  gap: 10rpx;
}

.record-title {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.record-kind {
  flex-shrink: 0;
  font-size: 18rpx;
  color: var(--zy-accent);
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  border-radius: 6rpx;
  padding: 2rpx 10rpx;
}

.record-meta {
  display: block;
  margin-top: 6rpx;
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.record-file {
  display: block;
  margin-top: 6rpx;
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.record-path {
  display: block;
  margin-top: 6rpx;
  font-size: 22rpx;
  color: var(--zy-text-dim);
  word-break: break-all;
}

.record-chapters {
  display: flex;
  align-items: center;
  gap: 12rpx;
  margin-top: 8rpx;
}

.record-chapter-ok {
  font-size: 20rpx;
  color: #22c55e;
}

.record-chapter-fail {
  font-size: 20rpx;
  color: #ef4444;
}

.record-note {
  display: block;
  margin-top: 8rpx;
  font-size: 20rpx;
  color: var(--zy-accent);
}

.record-actions {
  display: flex;
  flex-direction: column;
  gap: 10rpx;
  flex-shrink: 0;
}

.record-action {
  padding: 8rpx 14rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 8rpx;
}

.record-action-del {
  border-color: var(--zy-danger, #e5484d);
}

.record-action-text {
  font-size: 22rpx;
  color: var(--zy-accent);
}

.record-action-del .record-action-text {
  color: var(--zy-danger, #e5484d);
}

.empty-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120rpx 40rpx;
}

.empty-text {
  font-size: 28rpx;
  color: var(--zy-text-dim);
}

.empty-sub {
  margin-top: 12rpx;
  font-size: 22rpx;
  color: var(--zy-text-dim);
  opacity: 0.7;
}
</style>
