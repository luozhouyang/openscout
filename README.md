# OpenScout

本地优先的选品研究工作台，采用 **Go + Wails v3 单进程桌面应用**：

- Go 后端内置 SQLite 数据层、River 任务引擎、扩展 WebSocket 通道、领域分析/利润/报告引擎与 Wails bindings。
- React 19 + Vite 前端通过 Wails v3 generated bindings 调用 Go 服务，通过 typed runtime events 接收实时事件。
- Chrome MV3 扩展通过本机通道 `127.0.0.1:47831`（`/ws`、`/health`）与桌面端通信。
- 本地优先：数据默认保存在系统用户数据目录，兼容旧版 SQLite 数据库与 `secrets.key`/`secrets.json` 格式。

## 文档

- 中文文档：<https://luozhouyang.com/openscout/>
- English documentation: <https://luozhouyang.com/openscout/en/>

文档源码维护在统一站点 [`luozhouyang.com`](https://github.com/luozhouyang/luozhouyang.com/tree/main/src/content/docs/openscout)。

## 目录结构

```text
.
├── apps/
│   ├── desktop/                 # Wails v3 桌面应用
│   │   ├── main.go
│   │   ├── services/            # Wails 绑定服务（System/Products/Profit/Research/...）
│   │   ├── internal/            # app 生命周期、SQLite、taskengine、channel、domains 等
│   │   ├── build/               # Wails 平台打包配置与资源
│   │   ├── Taskfile.yml
│   │   └── frontend/            # React 19 + Vite 前端与生成的 bindings
│   └── extension/               # WXT Chrome MV3 扩展与页面适配器
├── packages/
│   ├── contracts/               # 领域 schema 与扩展共享类型
│   ├── shared/                  # 错误、脱敏等基础工具
│   └── ui/                      # UI 组件库
├── tests/                       # 扩展与共享测试 setup / fixtures
└── tools/                       # 扩展采集与 marketplace 调试工具
```

## 常用命令

| 命令                               | 作用                                                        |
| ---------------------------------- | ----------------------------------------------------------- |
| `pnpm install`                     | 安装前端/扩展 workspace 依赖                                |
| `pnpm dev` / `pnpm desktop`        | 启动 Wails 桌面开发模式（`wails3 dev`）                     |
| `pnpm web:dev`                     | 仅启动前端 Vite 开发服务器                                  |
| `pnpm build`                       | 构建桌面应用（`wails3 task build`）                         |
| `pnpm setup:linux-apparmor`        | Linux 安装 AppArmor userns profile，修复 WebKitGTK 沙箱启动 |
| `pnpm web:build`                   | 仅构建前端到 `apps/desktop/frontend/dist`                   |
| `pnpm test`                        | 运行所有 workspace 测试（前端、扩展、契约等）               |
| `pnpm test:go`                     | 运行 Go 全量测试                                            |
| `pnpm test:web`                    | 运行前端 Vitest                                             |
| `pnpm test:extension`              | 运行扩展 Vitest                                             |
| `pnpm check`                       | 仓库 lint / 类型检查                                        |
| `apps/desktop/scripts/test-all.sh` | 本地一键验证 Go/前端/扩展                                   |

Go 侧常用命令：

```bash
cd apps/desktop
export PATH="$(go env GOPATH)/bin:$PATH"   # 确保 wails3 在 PATH 中
wails3 generate bindings -ts               # 重新生成 TypeScript bindings
go vet ./...
go test ./... -race -count=1
wails3 task build                          # 构建当前平台产物到 bin/
```

## 构建与打包

`apps/desktop/build/` 包含 Wails v3 平台配置（macOS/Windows/Linux）与 Taskfile；`wails3 task build` 会依次执行绑定生成、前端构建与 Go 编译。发布流程、平台依赖与签名/公证说明见统一文档站 <https://luozhouyang.com/openscout/>。

## Linux 开发环境（Ubuntu 24.04+）

- WebKitGTK 依赖 unprivileged user namespace。Ubuntu 24.04 默认启用 AppArmor 限制，未配置时应用启动会出现 `bwrap: setting up uid map: Permission denied` / `Failed to fully launch dbus-proxy`。首次开发前运行一次（需要 sudo）：

  ```bash
  pnpm setup:linux-apparmor
  ```

  脚本按当前仓库绝对路径生成并加载 `/etc/apparmor.d/openscout`；仓库移动或换克隆目录后需重新运行。临时调试可用 `WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 pnpm dev`，但不建议长期使用。

- pnpm 12 自管理安装若跳过自身 postinstall，会留下无 shebang 的 `pnpm` 启动器，wails3 内置 task runner 直接执行时会报 `task: precondition not met` / `pnpm not found`。`pnpm dev`、`pnpm desktop`、`pnpm build` 会先运行 `apps/desktop/scripts/preflight.mjs` 自动用 pnpm 自带 `install.js` 修复；直接执行 `wails3 task build` 前可先运行 `node apps/desktop/scripts/preflight.mjs`。

## 扩展加载与配对

1. 构建扩展：`pnpm --filter @openscout/extension build`。
2. Chrome/Edge 打开 `chrome://extensions`，启用开发者模式。
3. “加载已解压的扩展程序”，选择 `apps/extension/dist/chrome-mv3`。
4. 启动 OpenScout 桌面应用；扩展会自动连接本机通道 `ws://127.0.0.1:47831/ws`，首次连接时在桌面 UI 中批准配对。

扩展健康检查：`http://127.0.0.1:47831/health`。采集失败、验证码、403/429 会显式停止并提示，不实现绕过。

## 数据与兼容性

- 默认数据目录沿用旧版用户数据目录布局；SQLite 迁移只增表/列，不破坏旧版读取。
- 旧版 AES-GCM `secrets.key` / `secrets.json` 与 keyring 适配保持兼容。
- 数据库备份使用 `VACUUM INTO` 到 `database/backups/`，可通过设置页触发。
- 发布切换与回滚说明见统一文档站 <https://luozhouyang.com/openscout/>。

## 安全与原则

- 扩展通道仅监听回环地址 `127.0.0.1`；配对需要用户在桌面端显式批准。
- API Key 仅在本地加密保存，前端不回读，日志与错误脱敏。
- 无数据时展示缺失/数据不足，不伪造供应商、销量、增长率或证据。
- 仅采集正常页面，不绕过平台限制，不存储无关个人信息。
