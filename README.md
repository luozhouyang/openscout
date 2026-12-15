# Open Product Scout

本地优先的 AI 选品工作台：Electron 桌面应用 + 浏览器扩展采集 + SQLite 证据库 + 可验证的分析/利润/报告引擎 + Agent（MCP + Skills）。

在线文档：https://luozhouyang.github.io/product-scout/

## 当前状态

核心链路已实现：Amazon/Etsy/Temu 采集、数据清洗与观测、六大分析引擎、机会评分、利润计算（含固定投入/MOQ/回本测算）、报告导出、产品六问报告、Agent 流式对话、MCP 工具（共 42 个，含 4 个 social、5 个 product 与 entry strategy 工具）、Skills 与 Prompt Injection 防护；设置页覆盖平台、数据源、扩展、AI Provider、Skills 与数据库。

- 评论 Repository 已接入产品与市场客户分析；没有评论证据时保持显式缺失，不补 0。
- 趋势页仅展示已持久化观测；外部趋势关键词搜索（`search_trend_keywords`）依赖注入趋势 provider，当前桌面端未注入时显式返回 unsupported，未配置或无观测时保持显式不足，不伪造增长。
- 桌面端包含仪表盘、产品库、独立追踪页、发现页（细分市场/机会/市场与趋势/社媒）、利润、采购、报告与设置。

## 功能概览

- **发现页人工运行**：“细分市场”页可手动运行本地确定性聚类；不填关键词也可运行，不访问外部平台、不调用 LLM。运行后自动建立 `derived` 机会-产品关联，并展示扫描数量、有证据数量、新增关联数与 warnings（如本地语料边界、截断、未归组 Listing）。
- **历史关键词回填**：产品库关键词 facet 为空时先“预览回填”（dry run，不写库），确认后再执行历史 `mode=search` 搜索任务的关键词回填；重复执行幂等，只处理 `mode=search` 任务，不伪造 quick/session 关键词。
- **追踪工作台**：产品库默认展示“待评估”（`undecided`）；`watch`/`pursue` 产品在独立“追踪”页管理，支持手动刷新固定主 Listing、比较最新与上一条 observation 的真实变化、按缺失项给出下一步入口。刷新 cadence 默认 `manual`，显式选择 `daily`/`weekly` 前需确认，且依赖已连接并配对的浏览器扩展；App 关闭后不会后台刷新。
- **六问产物与报告**：需求/竞争/客户分析、进入策略与产品报告由真实服务组装；缺少分析或利润场景的章节显示“无可用数据/数据不足”，不填充虚构结论。
- **机会评分**：机会分不再由 confidence 推导。机会详情可查看各证据维度分与缺失维度，并可“重新评分”；只有带 evidence 的 `growth`/`competition`/`profitability` 自动计分，`demand`/`entryFeasibility` 因缺少方法学保持缺失；证据覆盖率 ≥ 0.6 才显示总分，否则显示“未评分/数据不足”。
- **市场与口径**：市场过滤与 legacy fallback 在桌面、MCP 与发现中共用同一解析器（`market-matching`）；旧未标记市场的 Listing 按币种 fallback 并附带 warning。显式支持 SG/SGD 市场。
- **利润与报价**：利润计算器支持固定投入/MOQ/回本测算，报价可带入采购成本；已保存利润场景会记录报价 provenance（仅当采购成本仍来自该报价时保留），按缺失/未测算状态显示而不是 0。SG 缺失内置 Etsy/Temu 费用规则时提示手动填写或返回 `requiresConfiguration`，不编造费率。

## 技术栈

- **pnpm workspaces** + **Vite+**（开发、构建、测试、lint、格式化、任务编排）
- **Electron** + React 19 + TanStack Router/Query
- **SQLite + Drizzle**（本地优先、FTS5）
- **AI SDK 7**：`ToolLoopAgent`、`useChat`、自定义 IPC `ChatTransport`（不启动本地 HTTP 端口）
- **MCP**：进程内工具注册表 + stdio Server，同一份 42 个工具定义（提供 15 个工具的 core 预算与完整的 full 预算）
- **Playwright**：Electron 与扩展 E2E（缺少构建/浏览器时跳过）
- **Node.js >= 22.18.0**、**pnpm 12**

## 目录结构

```text
.
├── apps/
│   ├── desktop/        # Electron main / preload / React renderer
│   └── extension/      # WXT Chrome MV3 扩展与页面适配器
├── packages/
│   ├── contracts/      # IPC、领域 Schema、事件
│   ├── shared/         # 错误、ID、时间、脱敏等基础工具
│   ├── database/       # SQLite Schema、迁移、Repository
│   ├── core/           # 应用服务与组合根
│   ├── task-engine/    # 持久化任务调度/执行
│   ├── connector-sdk/  # Connector 契约与 Registry
│   ├── connectors/     # Amazon/Etsy/Temu/趋势/评论/供应商连接器
│   ├── data-engine/    # 归一化、去重、质量评估、管线
│   ├── intelligence/   # 发现、市场、客户、竞争、评分、进入策略
│   ├── profit-engine/  # 成本、费用规则、利润与模拟
│   ├── report-engine/  # Markdown/HTML/CSV/XLSX 报告
│   ├── agent-runtime/  # AI SDK 7 Agent、Planner、Executor、Skills、Safety
│   ├── mcp-server/     # MCP 工具、资源、进程内客户端、stdio Server
│   └── ui/             # shadcn/Base UI + Tailwind 组件
├── skills/             # 六大研究 Skill + 平台 Skill
├── tools/              # 边界检查等仓库工具
├── tests/              # 集成、fixture、Playwright E2E
└── docs/               # 本地设计/验收文档（gitignored）
```

## 常用命令

| 命令                                         | 作用                               |
| -------------------------------------------- | ---------------------------------- |
| `pnpm install`                               | 安装依赖                           |
| `pnpm dev`                                   | 启动桌面开发环境                   |
| `pnpm check`                                 | 格式检查 + lint + 类型检查         |
| `pnpm check:fix`                             | 自动格式化并修复可修复的 lint 问题 |
| `pnpm check:boundaries`                      | 校验 workspace 依赖边界            |
| `pnpm test`                                  | 运行全部单元/集成测试              |
| `pnpm build`                                 | 构建全部 workspace                 |
| `pnpm ready`                                 | check + boundaries + test + build  |
| `pnpm --filter @product-scout/desktop build` | 只构建桌面应用                     |
| `pnpm exec playwright test`                  | 运行 E2E（不可用时自动跳过）       |

## 开发与验证

```bash
pnpm install
pnpm check
pnpm check:boundaries
pnpm test
pnpm build
```

测试不访问外网。E2E 需要先构建桌面应用并安装 Electron；缺失时 `test.skip` 而不是伪造通过。

## 扩展加载

1. 构建扩展：`pnpm --filter @product-scout/extension build`。
2. Chrome/Edge 打开 `chrome://extensions`，启用开发者模式。
3. “加载已解压的扩展程序”，选择 `apps/extension/dist/chrome-mv3`。
4. 启动桌面应用；扩展会自动连接本机通道，首次连接时在桌面弹窗中批准配对。

桌面与扩展通过本机 WebSocket 通道通信（默认端口 `47831`）；采集失败、验证码、403/429 会显式停止并提示，不实现绕过。

## 安全与数据

- API Key 只存在 Electron main，使用 `safeStorage` 加密；渲染进程永不回读，日志/错误脱敏。
- 外部页面、评论、工具结果进入模型上下文前会加 `<untrusted-data>` 围栏并限长。
- 高风险工具需要应用/用户确认；模型输入不能自行确认。
- 无数据时显示缺失/不可用，不生成虚构供应商、销量或证据。
- 仅采集正常页面，不绕过平台限制，不存储无关个人信息。

## 已知限制

- Amazon/Etsy/Temu 页面结构会变化；选择器集中在 Adapter，失败时返回 `EXTRACTION_FAILED`，不猜测数据。Amazon 仅支持 `amazon.com`/`www.amazon.com`，不采集其他 ccTLD。
- 评论、关键词、趋势、销量或销售额等缺少来源时显示“数据不足/不可用”，不补 0。评论 Repository 已接入产品/市场客户分析，但市场客户分析仍依赖评论证据；国家分布反映评论者分布，不代表买家全量。
- 关键词/趋势需要导入观测或注入外部趋势 provider（如 TrendConnector）；未注入时趋势工具显式不足，桌面端趋势页仅展示已有观测、无观测时显示空状态，发现引擎当前趋势方向为 `unknown`。
- 销量/销售额仍需外部来源或明确的估算方法学，不推测。
- 市场分析基于本地持久化 Listings，不代表平台全量市场；按市场/平台统一过滤（桌面、MCP、发现共用 `market-matching`），未标记旧数据按币种 fallback 并带 warning；跨平台市场分析需要先校准商品口径、市场覆盖、统计周期与销量估算方法，首期不做直接对比。
- SG/SGD 语料按币种统计，不能证明是新加坡买家；市场概览在无匹配币种 Listing 时提示切换市场，不自动换算币种。SG 无内置 Etsy/Temu 费用规则时需手动填写或返回 `requiresConfiguration`/`fee_rule_requires_configuration`，不编造费率。
- 机会总分仅在证据覆盖率达 60% 时出现，否则显示“未评分/数据不足”；confidence 不作为任何维度分，当前自动维度仅 `growth`/`competition`/`profitability`（需 evidence，profitability 还需报价 evidence），`demand`/`entryFeasibility` 因缺少方法学保持缺失；重新评分不会追加重复分数行。
- 利润率只来自已保存产品场景，否则显示“未测算”；报价 provenance 仅保留至用户手动修改采购成本。
- 发现默认最多扫描 500 条本地 Listing，超出提示 `listings_truncated`，未分组 Listing 提示 `listings_without_product`；发现只使用本地语料（`local_corpus_only`），不重新抓取、不调用 LLM。
- 追踪页主 Listing 固定并显示，离开 `watch`/`pursue` 会重置 cadence；自动刷新不绕过登录/验证码/频率限制，只在 App 打开且扩展连接时运行，默认手动刷新，只刷新主 Listing。被暂停或删除的刷新任务可重试。
- 供应商连接器（Alibaba/1688）已注册到 `ConnectorRegistry`，但默认未配置授权 JSON endpoint，采集返回不可用；不抓取页面、不自动下单或议价，也不生成虚构供应商/报价。供应商与报价保持手工或未来 connector 输入。
- Agent E2E 在缺少 Electron 二进制或构建产物时会自动跳过，不下载浏览器。

## 设计文档

`docs/` 为本地设计/实施文档目录，按仓库策略不提交到版本库。
