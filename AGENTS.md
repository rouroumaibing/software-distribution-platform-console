# Console 仓 AI 约定

## 三方一致（硬性）

- 已落地行为的事实源 = `src/`；未落地规格 = docs 仓 `console/CONSOLE-UI-DESIGN.md` §0 与 `features/` 分章；原型只是交互示意，非事实源。
- 改路由、运行中心视图 key、组件详情 Tab、左栏导航前，先读 DESIGN §0 与对应分章，再改源码。
- `RUN_VIEWS`、`allTabs`、`visibleGroups` 三类机械枚举由源码生成。改源码后**必须**跑 `pnpm contract:sync`：它同步 docs 仓原型生成块、设计文档契约表与 `contract/console-contract.json`。
- 生成块（`// @sdp-contract BEGIN/END`）内的手改会被 `pnpm contract:check` 判 FAIL。原型领先于实现的探索项写在生成块**外**并标 `PLANNED`，不参与比对。
- 三方层级、映射表等规则正文只存在于 DESIGN §0 与 `scripts/contract-lib.mjs`，本文件不复制，避免多源漂移。

## 两套 gate 与适用时机（硬性）

| 改什么 | 走哪套 | gate |
| --- | --- | --- |
| 契约 / 协议 / 生成物 | 契约 gate（本文件上文） | `pnpm contract:check`、`python ../software-distribution-platform-docs/shared/governance/sync.py --check --repo console` |
| AI 行为 / 验证举证 / 红线 | harness 审计（governance/） | `governance/redlines.yaml` 的机器判据；审计建议走 miss-log 回流，本人不自评风险、不改红线 |

- harness redlines 的**同构键**（forbidden_words / ai_writable_paths / thresholds / protected_paths）权威在 docs 仓 `shared/governance/redlines.base.yaml`；本仓 `governance/redlines.yaml` 的 `@sdp-governance BEGIN/END` 块由生成器写入，**不要手改**（CI 会 FAIL）。改同构键先改 base 再跑生成器。
- 契约 gate 漏检写进本仓 `governance/miss-log.md` 走漏检回流，不要只在聊天里提。

## 跨仓检出语义与 pin 纪律

- 本仓 CI 检出 docs 双份：`software-distribution-platform-docs` 按 `contract/docs.pin`（记录 docs 检出点完整 SHA）——原型/设计文档生成块是本仓 src 的派生物，「权威验派生」必须钉住派生仓 SHA，否则判定取决于 docs 推送时序；`docs-live` 跟随 docs @main——governance 自检里 baseline 是权威，「派生读权威」用 live。
- 配套变更（改 src 枚举 + 重新生成 docs 块）须先推 docs，再在本仓同一 commit 内更新 `contract/docs.pin` 后推送本仓。
- 本仓 CI 另受 docs 仓 CI 的 `convergence` job（每日定时）巡检兜底：stale pin 或「src 已改、docs 块未跟齐」会在巡检中以 live heads 复判，FAIL 即真信号。
- 本地开发不受 pin 影响：pre-commit 与提交前 gate 读 sibling docs 工作区（live），pin 只约束 CI 检出。

## 提交前 gate

`pnpm contract:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build && python ../software-distribution-platform-docs/shared/governance/sync.py --check --repo console`

- 首次在本仓工作需跑 `pnpm hooks:install` 安装 pre-commit（契约检查）。
- docs 仓默认位于 `../software-distribution-platform-docs/console`；CI 用 `SDP_DOCS_CONSOLE` 覆盖。
