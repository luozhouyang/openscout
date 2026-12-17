# OpenScout Go + Wails 发布检查清单

## 平台依赖

- **macOS**：Xcode Command Line Tools；签名使用 `Developer ID Application` 证书，公证使用 `notarytool` 凭据。支持 universal binary（arm64 + amd64）。
- **Windows**：Go 1.26+，WebView2 Runtime（安装器可提示引导安装），NSIS 或 MSIX 打包工具链与代码签名证书。
- **Linux**：GTK4 + WebKitGTK 6.0 开发/运行库；按发行版打包 deb/AppImage。

## 构建与版本

- [ ] 版本号同步：根 `package.json`、`apps/desktop/frontend/package.json`、`apps/desktop/build/config.yml`、Go `version`（`apps/desktop/main.go`）。
- [ ] `cd apps/desktop && wails3 generate bindings -ts` 生成结果无警告且已提交。
- [ ] `cd apps/desktop && wails3 task build` 成功生成当前平台产物。
- [ ] 三平台产物可运行：macOS `.app`/`.dmg`、Windows 安装器、Linux deb/AppImage。

## 测试门禁

- [ ] Go：`go vet ./...` 与 `go test ./... -race -count=1` 通过。
- [ ] 前端：`pnpm --filter @openscout/web test` 与 build 通过。
- [ ] 扩展：`pnpm --filter @openscout/extension test` 与 build 通过。
- [ ] 旧 SQLite fixture 迁移 + 备份恢复测试通过。
- [ ] 扩展协议 fixture 回放 + 实际扩展配对验证通过。

## 功能冒烟

- [ ] 首次启动创建数据目录与数据库。
- [ ] 复制旧版用户数据目录后可直接打开且数据完整。
- [ ] 关闭窗口隐藏到托盘；托盘恢复/退出正常。
- [ ] 单实例：再次启动聚焦已有窗口。
- [ ] 开机启动开关：macOS 登录项 / Windows 启动项 / Linux autostart 文件生效并可关闭。
- [ ] 扩展连接、配对、拒绝、撤销；任务下发与采集回传正常。
- [ ] 产品/发现/利润/采购/报告/追踪/社媒/设置页面读写正常。
- [ ] 报告导出 XLSX/CSV/Markdown/HTML 可打开。
- [ ] 数据库备份功能可用并给出恢复提示。
- [ ] 更新检查（启用时）可发现并校验 Release；未配置时返回 disabled。
- [ ] 退出应用后无残留进程/端口。

## 签名、公证与发布

- [ ] macOS：`codesign` 验证通过；`xcrun notarytool submit` 成功并 `stapler` 附加票据；`spctl -a -vv` 通过。
- [ ] Windows：安装器与可执行文件签名；SmartScreen/杀软检查通过。
- [ ] Linux：包校验和与桌面文件、图标、依赖声明检查通过。
- [ ] 生成并上传 `SHA256SUMS` 与 Release notes。
- [ ] 记录已知不可逆变更与回滚方式（见 `docs/go-wails/rollback.md`）。
