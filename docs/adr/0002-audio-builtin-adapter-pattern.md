# 音频内置源开关：硬编码 adapter + plugin 推 key

**Status**: accepted (2026-08-26)

为支持硬编码 adapter（如 LrtsAdapter）随 plugin 启用/禁用，复用 `musicBuiltins` 模式：shared 仓写 `LrtsAudioAdapter extends AudioAdapterBase`，plugin 在 `sources.audioBuiltins` 数组里推 `{ key: 'lrts', name: '懒人听书' }`，App 端 `audioFactory.enableBuiltinKey('lrts')` 后注册到 audio factory。`audioBuiltins` 是 plugin 仓的"开关描述符"，adapter 代码本身（接口 + 解析逻辑）固定在 shared 仓，跟 `comicBuiltins` / `musicBuiltins` 一致。

## 考虑过的选项

- **A. MusicFree 风格插件代码**（plugin 仓携带完整 JS 代码字符串，App 端沙箱执行）。**放弃**原因：audio 模块当前没有 MusicFree 插件沙箱机制，复用 music 的 `mountPluginSync` 会引入 audio 模块无用的复杂度；LRTS 是封闭 API（需反爬 + 鉴权），硬编码可控性更高。
- **B. LRTS 转 RSS 镜像**（plugin 仓写生成脚本，把 LRTS 全节目生成伪 RSS feed）。**放弃**原因：不能跨源搜索、不能按需实时拉新节目、定时全量重新生成成本高、跟现有 RSS 体系绑定太深。
- **C. 硬编码 + plugin 推 key**（本次方案）。复用现成模式，零架构创新成本。

## 后果

- plugin 仓 `sources.audioBuiltins` 数组新增 `{ key: 'lrts', name: '懒人听书' }`；`applyAggregatePlugin` 加 audioBuiltins 分发逻辑（参考现有 `musicBuiltins` / `comicBuiltins` 处理）。
- `packages/shared/src/audio/adapters/lrts.ts` 写 `LrtsAudioAdapter`；`factory.ts::getAudioAdapter(kind)` 加 `lrts` 分支；`AudioSourceKind` 类型加 `'lrts'`。
- `pruneBuiltinKeys(manifestDeclaredKeys)` 清理聚合清单不再下发的 key（plugin 不再推 `lrts` → 自动卸载）。**避免**老 LRTS adapter 残留。
- 后续接入更多封闭 API 型听书源（喜马拉雅 / 得到 / 蜻蜓）按相同模式：shared 仓加 adapter + plugin 推 key。**避免**每接一个源就改 audio factory interface。
- 跟 `musicBuiltins` 模式差异：music adapter 有 `getHotSongs` / `getPlaylistSongs` 等"复杂首页"接口，audio adapter 只有 `fetchShow` / `fetchEpisodes` / `searchShows` / `getCategories` / `getHomeFeed` 5 个方法。如果 LRTS 后续需要类似 music 的"复杂首页能力"，需要在 audio adapter interface 里加——但现阶段 LRTS 不需要。