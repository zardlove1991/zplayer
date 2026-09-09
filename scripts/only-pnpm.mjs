// preinstall 守卫：本仓库是 pnpm workspace，用 npm/yarn 装会写坏根 node_modules
// （npm 会把 .pnpm 硬链接目录换成自己的扁平结构 + 生成 package-lock.json，
//  workspace 子包链接全断 → dev 起不来）。零依赖，不联网，故意不用 only-allow 包。
const ua = process.env.npm_config_user_agent || ''
const pm = ua.split('/')[0]

// 无 user-agent 说明不是包管理器直接调用（比如手动 node 跑），放行
if (pm && pm !== 'pnpm') {
  console.error(`
┌────────────────────────────────────────────────────────────┐
│  本仓库只能用 pnpm 安装依赖，检测到：${pm}
└────────────────────────────────────────────────────────────┘

  请改用：

    corepack enable          # Node 18+ 自带，会按 packageManager 字段拉 pnpm 9.9.0
    corepack pnpm install

  如果 pnpm 命令报 "volta: command not found"，说明 Volta 装挂了，
  用上面的 corepack 绕过即可（详见 README / CLAUDE.md 排查经验）。

  若已经误跑过 npm install，先清理再装：

    rm -rf node_modules package-lock.json
    corepack pnpm install --frozen-lockfile
`)
  process.exit(1)
}
