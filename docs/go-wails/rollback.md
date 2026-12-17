# Go + Wails 切换回滚与数据保护预案

## 升级前备份

- 旧版用户数据目录布局完全复用，不迁移目录位置。
- 首次启动 Go 版本前建议备份整个用户数据目录；数据库备份使用 SQLite `VACUUM INTO` 生成到 `database/backups/pre-go-wails-<timestamp>.db`。
- `secrets.key` / `secrets.json` 保留原格式与备份；keyring 适配保持兼容。
- 首个 Go 版本迁移只新增表/列（nullable 或带默认值），不删除、不重命名旧表/列，也不清理 Agent 相关数据表。

## 回滚步骤

1. 退出 OpenScout（确认托盘/后台进程已结束）。
2. 备份当前用户数据目录（尤其是 `database/openscout.db`、`secrets.key`、`secrets.json`）。
3. 如需恢复数据，将 `database/backups/<timestamp>.db` 复制回 `database/openscout.db`，并移除同目录 `-wal`/`-shm` 临时文件。
4. 安装上一版本发行包并启动，确认数据可读。
5. 若新版本已写入旧版不识别的新列/新表，优先使用升级前备份恢复；不要手工删除旧表。

## 已知不可逆变更

- 当前 Go 版本迁移不执行破坏性 DDL；旧 Agent/MCP/AI 表结构在数据库中保留但不再被 UI 使用。
- 删除旧 TS 后端代码不影响运行时数据；回滚通过安装旧发行包完成。
