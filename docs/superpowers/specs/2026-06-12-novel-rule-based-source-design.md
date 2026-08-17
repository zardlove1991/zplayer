# 规则书源 + 换源 + 书签 设计方案

> 日期：2026-06-12
> 状态：已批准

## 概述

为 zplayer 小说模块增加三个功能，参考 eReader-master 项目：

1. **规则驱动书源** — JSON 规则配置 + cheerio 解析，零代码添加书源
2. **阅读器换源** — 阅读器内切换同一本书的不同书源
3. **书签** — 阅读器已实现，确认即可

## 设计决策记录

| # | 问题 | 决策 |
|---|------|------|
| Q1 | 平台优先级 | H5 + APP 同等重要 |
| Q2 | HTML 解析方案 | 直接用 cheerio（APP-VUE webview 支持 npm 包） |
| Q3 | 书源管理方式 | 内置默认规则 + 用户可导入 JSON |
| Q4 | adapter 实例化 | 一个规则书源 = 一个 RuleBasedAdapter 实例 |
| Q5 | 换源数据来源 | 传入 sources + 按需搜索，混合方案 |
| Q6 | 书签存储 | 阅读器已有实现（独立 storage key），不动 |
| Q7 | 规则 schema | 直接复用 eReader 的 source.ts JSON 结构 |
| Q8 | 阅读器 UI | 换源 popup 骨架已有，填充数据即可 |
| Q9 | 换源章节映射 | 按章节标题模糊匹配（复用 pickBestMatch） |
| Q10 | 管理入口 | 独立于 CMS 站点管理，小说模块内部管理 |

## 架构

### 新增文件

| 文件 | 职责 |
|------|------|
| `src/adapters/novel/sites/rule-based.ts` | RuleBasedAdapter 类，解释 JSON 规则 |
| `src/adapters/novel/rules/index.ts` | 内置规则汇总导出 |
| `src/adapters/novel/rules/generic-rule-a.ts` | 通用规则 A |
| `src/adapters/novel/rules/sourceForm.ts` | 通用规则 B |
| `src/adapters/novel/rules/generic-rule-b.ts` | 通用规则 C |
| `src/stores/novel-source.ts` | 规则书源 store（持久化，用户导入/导出） |

### 不改动的文件

- `INovelAdapter` 接口 — 不变
- `factory.ts` — 只多注册 adapter 实例
- `useNovel.ts` / `useNovelRanking.ts` — 不改
- `novel-reader/index.vue` 书签部分 — 已实现

### RuleBasedAdapter 核心逻辑

```ts
class RuleBasedAdapter implements INovelAdapter {
  constructor(private rule: NovelSourceRule) {}

  capabilities: 根据 rule 的 search/catalogs/content 字段动态声明

  search(keyword):
    1. 用 rule.search 构建 URL（支持 GET/POST）
    2. fetchText 拿 HTML
    3. cheerio.load + rule.search.rules 选择器提取结果

  getBookDetail(bookId):
    1. fetchText(bookId) 拿 HTML
    2. cheerio.load + rule.catalogs.rules 提取元信息（og:meta 选择器）
    3. 提取章节列表（wrapContainer 选择器）
    4. 处理分页目录（pagination 选择器，递归"下一页"）
    5. 处理重定向（redirect 选择器）

  getChapterContent(bookId, chapterId, chapterUrl):
    1. fetchText(chapterUrl) 拿 HTML
    2. cheerio.load + rule.content.rules 提取正文
    3. 处理多页拼接（pagination + "下一页"）
    4. 处理 lineBreak 模式（br 替换 vs p 标签）
    5. handler 后处理（replace 等）
```

### 换源数据流

```
从搜索页进入阅读器：
  aggregatedSearch → MergedSearchResult.sources[]
  → URL 参数传入 sources JSON → 直接展示

从书架进入阅读器：
  无 sources → popup 显示"搜索其他源"按钮
  → 点击用 title+author 调 aggregatedSearch → 展示列表

切换源：
  选新源 → getNovelBookDetail(新源) 拉目录
  → pickBestMatch 匹配当前章节标题 → 定位并加载
```

### 规则 JSON Schema

直接复用 eReader `source.ts` 的结构：

```ts
interface NovelSourceRule {
  name: string          // 书源名称
  origin: string        // 站点根 URL
  search: {             // 搜索规则（可选）
    pathname: string
    method: 'get' | 'post'
    queryType?: 'FormData'
    query: Record<string, any>
    rules: {
      wrapContainer: { selector: string }
      infomation: {
        image?: { selector: string; attr?: string; subPath?: boolean }
        bookName: { selector: string }
        author: { selector: string; handler?: { replace: string } }
        pathname: { selector: string }
        categories?: { selector: string; nthchild?: number }
        latestChapter?: { selector: string }
      }
    }
  }
  catalogs: {            // 目录规则（可选）
    rules: {
      pagination?: { selector: string; fullpath?: boolean }
      redirect?: { selector: string; nthchild?: number }
      wrapContainer: { selector: string }
      infomation: {      // 书籍详情元信息
        bookName?: { selector: string }
        author?: { selector: string }
        image?: { selector: string }
        // ... etc
      }
    }
  }
  content: {             // 正文规则（可选）
    rules: {
      wrapContainer: { selector: string }
      titleContainer?: { selector: string }
      pagination?: { selector: string }
      lineBreak?: 'br'   // br 换行处理模式
    }
    handler?: {          // 后处理
      replace?: Array<{ type: string; value: number }>
    }
  }
}
```

### 规则书源 Store

```ts
// stores/novel-source.ts
defineStore('novel-source', () => {
  sources: NovelSourceRule[]  // 持久化到 localStorage
  // 内置规则在初始化时自动加入（如果不存在）
  // 用户可通过 JSON 导入/导出
})
```

### factory.ts 注册逻辑

```ts
// 在现有硬编码 adapter 注册之后
const ruleSources = getNovelSourceStore().sources
for (const rule of ruleSources) {
  register(new RuleBasedAdapter(rule))
}
```

## 实现顺序

1. 安装 cheerio 依赖
2. 定义 `NovelSourceRule` 类型（复用 eReader schema）
3. 实现 `RuleBasedAdapter`
4. 移植 eReader 内置规则（先移 3-5 个验证）
5. 创建 `novel-source` store + 导入/导出
6. 注册到 factory
7. 填充阅读器换源 popup（传入 sources / 按需搜索 / 切换）
8. 验证书签已有实现完整

## 依赖

- 新增 npm 包：`cheerio`
- 复用现有：`INovelAdapter`、`factory.ts`、`useNovel.ts`、`novel-reader-engine.ts`（Bookmark 类型）
