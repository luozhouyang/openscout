# Architecture Decisions

## ADR-001 (superseded): TypeScript daemon + Electron shell

早期实现使用 Hono/Node.js 本地 daemon、共享 Web UI 与薄 Electron 桌面壳，配合 Agent/MCP/Skills 能力。该方案已被下方 Go + Wails 决策取代，历史记录保留。

## ADR-002: Go + Wails v3 单进程桌面应用

- 状态：Accepted
- 日期：2026-12-17

### 背景

将本地选品工作台从 Node.js daemon + Electron 壳收敛为单进程原生桌面应用，降低分发复杂度，同时复用 React UI 与 Chrome 扩展协议。

### 决策

- 使用 **Wails v3** 作为桌面壳与前后端绑定层；Go 后端内置原先 daemon 的能力。
- 数据层使用 **modernc.org/sqlite** + **goose/v3** 迁移；任务引擎使用 **riverqueue/river** + SQLite driver；领域计算、报告、利润、扩展通道全部 Go 化。
- 前端保留 React 19 + TanStack Query，业务页面通过 generated Wails bindings 与 typed runtime events 调用 Go 服务；移除 Agent/MCP/AI/Skills 功能与对应 UI。
- 保留 Chrome 扩展 channel 协议：`127.0.0.1:47831`、`/ws`、`/health`、`CHANNEL_PROTOCOL_VERSION = 1`。
- 保留现有 SQLite 用户数据目录与 `secrets.key`/`secrets.json` 格式兼容；首个版本不执行破坏性迁移。
- 错误协议沿用 `__PI_IPC_ERROR__:` + JSON `{code,message,retryable,context?}`，Go 服务与前端 `IpcClientError` 对齐。

### 影响

- 仓库清理旧 `apps/daemon`、Electron 壳、旧 TS 后端包与 Agent/MCP/AI 依赖，仅保留 Go 后端、React 前端、扩展与必要共享类型。
- 打包与发布由 Wails Taskfile/平台配置负责，更新器在未配置或开发环境返回 disabled。
