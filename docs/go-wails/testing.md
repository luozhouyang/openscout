# Go + Wails 测试矩阵

| 层级 | 命令 | 覆盖 |
| --- | --- | --- |
| Go 单元/领域 | `cd apps/desktop && go test ./... -race -count=1` | apperr/events/paths/database/domains/discovery/taskengine/channel/secrets/settings/logging/services |
| Go 静态检查 | `cd apps/desktop && go vet ./...` | 全量 Go 包 |
| 前端 | `pnpm --filter @openscout/web test && pnpm --filter @openscout/web build` | bindings 适配、错误/事件桥接、页面、路由 |
| 扩展 | `pnpm --filter @openscout/extension test && pnpm --filter @openscout/extension build` | 采集与消息协议、快写、社媒捕获 |
| Workspace | `pnpm test` | 前端、扩展、contracts/shared/api-schema/ui |
| 类型/格式 | `pnpm check` | 仓库 lint 与类型检查 |
| 一键脚本 | `apps/desktop/scripts/test-all.sh` | 依次执行 Go vet、Go -race、前端、扩展 |
| 本机 Wails 构建 | `cd apps/desktop && wails3 task build` | 生成 bindings、前端构建、Go 产物编译 |

Go 测试内包含旧 SQLite fixture 迁移、备份恢复、扩展通道 `/health`/`/ws` 协议 fixture 与 discovery/分析边界用例；测试不访问外网。
