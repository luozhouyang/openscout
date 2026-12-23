# Changelog

本项目按改动类型记录开发环境与用户可见变更。

## [Unreleased]

### Fixed

- 修复 Ubuntu 24.04+ 上 Wails/WebKitGTK 因 AppArmor 限制 unprivileged user namespace 导致的启动崩溃（`bwrap: setting up uid map: Permission denied`、`Failed to fully launch dbus-proxy`、`SIGTRAP`）：新增 `pnpm setup:linux-apparmor`，按当前仓库路径生成并加载 `/etc/apparmor.d/openscout`。
- 修复 pnpm 12 自管理安装缺失原生二进制时，wails3 内置 task runner 执行无 shebang 的 pnpm 启动器报 `task: precondition not met` / `pnpm not found` 的问题：新增 `apps/desktop/scripts/preflight.mjs`，自动调用 pnpm 自带 `install.js` 修复启动器。

### Changed

- `pnpm dev`、`pnpm desktop` 启动前运行 preflight，并在 Linux 上提示未生效的 AppArmor profile；`pnpm build` 构建前运行 preflight。
- 新增 `pnpm setup:linux-apparmor` 命令。
- 更新 `README.md`，补充 Linux 开发环境配置、AppArmor profile 更新时机及 preflight 用法。

### Removed

- 移除仓库内 `docs/` 目录的 git 追踪，项目文档统一维护在 `luozhouyang/luozhouyang.com` 仓库。
