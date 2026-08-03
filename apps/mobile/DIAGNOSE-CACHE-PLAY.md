# 缓存播放诊断步骤

## 第 1 步：触发诊断弹窗

打开 APP，从「我的 → 视频缓存」点任意一条**已下载完**的记录 → 跳到播放页时会弹一个诊断 modal。

modal 内容（4 字段）：

- `status=` —— entry 状态。必须是 `completed` 才走本地缓存
- `err=` —— 错误信息
- `seg=N/M` —— 下载的切片数 / 总数
- `查 siteId=...` —— 此次查询用的 key
- `库 keys: ...` —— store 里所有 entry 的 key（用于对比是否匹配）

**复制 modal 文本全文贴给我**。

## 第 2 步：核对文件清单

modal 弹完后**没播放**，立刻到手机文件管理器：

```
/storage/emulated/0/zplayer/下载/
```

找到出问题的那条剧目录（剧名带 6 位 hash 后缀），进去查看：

1. 有没有 `EP01-xxx/` 子目录？
2. `EP01-xxx/` 里有没有 `manifest.m3u8` 文件？
3. `EP01-xxx/segments/` 下有多少 `.ts` 文件？

**复制 ls -la 输出贴给我**。

## 第 3 步：adb logcat（可选）

如果第 1 步弹窗没出来（APP 异常崩溃）：

```bash
adb logcat -c       # 清空旧 log
adb logcat | grep -iE "zplayer|yb-video|hls\.js"
```

## 这些信息能确定 root cause

- `status` 是否 `completed` → 决定走 file:// 还是 online URL
- `seg` 数量 → 决定 `completed` 还是 `partial`
- `manifest.m3u8` 是否存在 → 决定 file:// 加载是 404 还是 CORS
- `keys` 列表 vs 查询 key → 决定 epKey 派生是否对得上
