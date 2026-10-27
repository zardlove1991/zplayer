# CLI 用 TypeScript 复用 shared，不用 Go

2026-10-27 立项 zplayer CLI（源探针）。最初倾向 Go 单二进制，最终决定用 TypeScript 直接 import `packages/shared`；分发先走 npm，之后用 `bun build --compile` 补单二进制形态。

**为什么不用 Go：**

1. **需要重写的不是 CLI，是整个 shared 领域层。** 9 个 video adapter（`packages/shared/src/video/adapters/*`，~1,900 行）+ tvbox 订阅解析 + IPTV m3u/XMLTV 解析（`live/iptvParser.ts`，353 行）+ `m3u8-strip`（1,097 行）+ `source-health`（430 行）/ `site-probe`（279 行），合计约 4,000 行 TS。Go 版等于重写这 4,000 行，并从此永久维护两份实现。
2. **探针的核心价值是「与 App 说同一句话」。** 用一个独立实现去验证另一个实现，产出的是两套真相而非可信度。CLI 说「这个源活着」而 App 播不了，工具就失去了全部意义。
3. **`m3u8-strip` 已有「三处一致性」硬约定**（包算法 + pLoader IIFE + vite 复用，见 CLAUDE.md）。Go 版会成为第四处，且是唯一一份没有回归样例约束的实现。
4. **复用优势在 Go 这边不存在。** 上述模块全部零 Vue / 零 Pinia 依赖，Node 可直接 import；Go 拿不到任何「共享代码」的收益。

**接受的代价：** 单二进制约 58MB（Go 约 15MB）；需要 Bun 作为构建工具（仅开发期）；npm 路径要求用户 Node ≥20。实测 `bun build --compile` 热启动约 10ms，与 Go 同级，启动差异不构成理由。

**否决的备选方案：**

- **Go 原生重写** —— 4,000 行重写 + 长期行为漂移风险。
- **Go + goja 内嵌 JS 跑 shared bundle** —— 零重写，但两层运行时、两套错误栈，调试成本高于收益。
- **Node SEA / pkg** —— 产物约 100MB，`pkg` 已停止维护，相对 Bun compile 无优势。

**后果：** CLI 的探针结论与 App 的播放行为天然一致；新增能力只需改 shared 一处，App 三端与 CLI 同时受益。代价是 CLI 无法脱离 shared 独立演进——这是刻意的，探针的可信度优先于实现自由度。
