# Todo

This project uses [Turborepo](https://turborepo.com/) and [pnpm](https://pnpm.io/) workspaces.

## Setup

Install dependencies from the repo root:

```bash
pnpm install
```

## Develop

Run the desktop app (Electron dev mode):

```bash
pnpm dev
```

Build for production:

```bash
pnpm build:win    # Windows x64 NSIS installer -> release/
pnpm build:mac    # macOS dmg (x64 + arm64) -> release/
```

## Project layout

- `electron/` — Electron main process + preload script
- `src/` — Vue 3 renderer process
  - `data/` — 从主项目复制的业务逻辑 (adapters/stores/composables/api), 桌面端适配
  - `uni-shim/` — uni.* API 桌面化适配层
  - `components/` — 桌面端 UI 组件 (TitleBar / Sidebar / FooterPlayer)
  - `views/` — 页面 (Home / Detail / Player / Search / Sources / Favorites / Settings)
