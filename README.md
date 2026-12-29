# software-distribution-platform-console
软件发布平台前端。技术栈：vue3 + vite + TypeScript，包管理 pnpm。

## 本地开发 / 管理命令

管理命令入口为 `package.json` scripts（pnpm）；服务启停、清理的底层实现见 `scripts/`，`pnpm run` 可查看全部脚本。**构建与本地管理命令自包含**：构建 / 启停 / 清理 / 打包命令只依赖仓内脚本（`scripts/*.sh`、`build/console/build.sh`），不依赖仓库外的任何脚本 —— 起服务用 `pnpm start:dev`，产出镜像 / 交付包用 `pnpm image`。部署辅助（本地 kind 联调自签证书等）需引用跨仓脚本，属可选、非本仓构建依赖，详见下文「TLS 证书」。

**构建产物统一落在 `output/` 下**（vite 产物 `output/dist`、依赖预构建缓存 `output/.vite`、本地自签证书 `output/certs`、`pnpm image` 的交付产物），清理即一条 `rm -rf output`；仓库根不产生 `dist/`（历史位置由 `pnpm clean` 兜底清理）。

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 启动本地 Vite 开发服务（裸 `vite`，前台运行） |
| `pnpm start:dev` | 托管启动本地开发服务（`scripts/svc.sh start`：pid 文件 + 进程组管理，启动前自动清理旧实例） |
| `pnpm stop:dev` | 停止本地开发服务（`scripts/svc.sh stop`，按 pid 文件 + 进程特征兜底清理） |
| `pnpm build` | 类型检查 + 生产构建：`vue-tsc --noEmit && vite build` → `output/dist/` |
| `pnpm typecheck` | 仅做 TS / Vue 类型检查（`vue-tsc --noEmit`） |
| `pnpm lint` | 代码规范检查（`scripts/lint.mjs`） |
| `pnpm preview` | 本地预览生产构建（`vite preview`，服务于 `output/dist`） |
| `pnpm package` | Vite 生产构建（`vite build`，不带类型检查；与 `build` 的区别：仅产出静态资源） |
| `pnpm image` | 组件打包：`output/dist` → nginx 运行时镜像 + charts → 交付包 `output/console_<version>_<arch>_<北京时间秒级时间戳>.tar.gz`（如 `console_26.12.0_amd64_20261130164426.tar.gz`；默认版本 `26.12.0`、x86，可用 `pnpm image -- <version> --arm64` 指定；命名规范见 docs 仓 `shared/VERSIONING.md`） |
| `pnpm contract:sync` | 从 hub swagger 重新生成 API 契约层（`scripts/contract-sync.mjs`） |
| `pnpm contract:check` | 校验契约层与 hub swagger 一致（不改文件，CI gate） |
| `pnpm hooks:install` | 安装仓内 git hooks（`core.hooksPath` → `scripts/hooks`） |
| `pnpm clean` | **先停本地开发服务**，再删生成物（`output/`，及历史位置 `dist/ .vite/ coverage/ .run/` 与散落单文件），保留下载依赖 node_modules（`scripts/clean.sh`） |
| `pnpm clean -- --no-stop` | 同上，但跳过停服务（CI / 无服务场景；也可用 `NO_STOP=1 pnpm clean`） |
| `pnpm clean:deep` | 删生成物 + 全部下载依赖（`node_modules/ .pnpm-store/`）（`scripts/clean.sh --deep`） |

## 契约测试（node 冒烟，数量即契约）

前端契约不跑 vue-tsc/vite，而是 `scripts/*.mjs` 的 node 冒烟断言；**用例数量本身是契约**——改断言条数要在 PR 里说明理由。`pnpm test` 聚合跑以下全部套件（`test:e2e` 除外，需真实环境，单独运行）：

| 命令 | 覆盖范围 |
| --- | --- |
| `pnpm test` | 聚合执行 15 个契约套件（下列为其中主要几项） |
| `pnpm test:runcenter` | 运行中心（RunsTab / 执行模型与异常分支展示） |
| `pnpm test:prototype-contract` | 原型契约（视图与 docs 仓 IA 原型的结构对齐） |
| `pnpm test:layout-shell` | 布局外壳 |
| `pnpm test:theme-search` | 暗色主题（C-02 双主题令牌）+ ⌘K 全局搜索（C-01） |
| `pnpm test:pipeline` | 流水线全生命周期 UI（C-12：列表/编辑器/executionMode/删除 409 reasons） |
| `pnpm test:service-tree` | 服务树页交互契约 |
| `pnpm test:platform-perm` | 平台/组件级权限管理 UI（含 `validateSubjectInput` / `failMsg`（409 `reasons` 优先）等 `utils/permission.ts` 纯函数契约） |
| `pnpm test:run-control` | 运行控制相位策略（可取消 / 可重跑判定，见 `scripts/run-control-smoke.mjs`） |
| `pnpm test:clipboard` | 剪贴板工具 `copyText` 降级行为契约 |
| `pnpm test:property` | 属性测试（`scripts/property-test.mjs`） |
| `pnpm test:utils-pure` | `utils/` 纯函数契约 |
| `pnpm test:e2e` | 端到端验证（`scripts/e2e-verify.mjs`，需运行中的环境，**不在** `pnpm test` 聚合内） |

## 认证（Keycloak 真对接，本地 deploy 默认开启）

- 登录直达：未登录访问任何受保护路由 → router 守卫直接 `auth.login()` 跳 Keycloak 托管登录页（Authorization Code + PKCE），回调 `/auth/callback` 后按 state 回跳原目标路由；认证入口与 Keycloak 之间没有中间页。
- 首登强制改密闭环：种子/管理员建的临时密码用户在 Keycloak 走 `UPDATE_PASSWORD` required action；auth callback 检测「本次登录刚完成改密」（密码凭证 `createdDate` ≈ token `auth_time`，经用户自身 token 调 Keycloak Account API `/account/credentials?credentialType=password`）→ 主动登出回登录页，用新密码重登。检测失败降级放行（不阻断登录）。
- 运行时配置经 chart values `auth.*` → ConfigMap `config.js` → `window.__APP_CONFIG__` 注入（issuer/clientId/redirectUri 与 hub 侧同源，issuer 三方一字不差，详见 `docs/shared/KEYCLOAK.md` §6.5）。认证恒开启：产物不带任何运行时认证开关；纯 UI 开发旁路 `VITE_AUTH_DISABLED` 限定在 vite dev server（`src/stores/auth.ts` 以 `import.meta.env.DEV` 静态门禁，生产构建中该分支被消除）。

## TLS 证书（交付契约 / 本地自签）

> 单一真源：证书生成器的定位、secret 名 / key / 消费方契约统一记录在
> [`docs/shared/CERTIFICATES.md`](https://github.com/rouroumaibing/software-distribution-platform-docs/blob/main/shared/CERTIFICATES.md)。
> 本证书是**商用 CA 证书申请之前的替代证书**（dev/staging 占位）。

console 的 HTTPS 由**两个集群内 Secret** 承载，**镜像与交付包不携带任何证书或私钥**：

| Secret | 类型 | 必需 key | 消费方（容器内引用） |
| --- | --- | --- | --- |
| `console-tls` | `Opaque` | `ca.crt` `server.crt` `server.key` | console chart 挂到 pod 内 `/etc/nginx/ssl`（`defaultMode 384`），nginx 443 监听使用；同一 `ca.crt` 另被 console `BackendTLSPolicy`（`gatewayRoute.caSecretName`）与 hub `auth.trustedCASecret` 复用。见 `build/console/charts/.../templates/deployment.yaml` |
| `console-ingress-tls` | `kubernetes.io/tls` | `tls.crt` `tls.key` | Gateway https listener 终结外部 HTTPS（certificateRefs 引用）。见 pytest 部署用例内嵌 Gateway |

- **生产环境：由运维手工创建这两个 Secret**（证书来自你自己的 PKI / CA），组件只在容器内引用 —— 与参考工程 `old/go-devops` 的做法一致（`chart` 只声明 `secretName`，部署流程不生成私钥）。示例：

  ```bash
  kubectl -n sdp-workflow create secret generic console-tls \
      --from-file=ca.crt=ca.crt --from-file=server.crt=server.crt --from-file=server.key=server.key
  kubectl -n sdp-workflow create secret tls console-ingress-tls --cert server.crt --key server.key
  ```

  Secret 名可改：`console-tls` 改 console chart 的 `cert.secretName` 与 `gatewayRoute.caSecretName`（两者是 console chart 的引用入口）；`console-ingress-tls` 改 pytest 部署用例内嵌 Gateway 的 https listener `certificateRefs`（该引用不在 chart values 内）。
  - **本地联调**：没有 PKI 时用统一证书生成器（脚本真源在 hub 仓 `scripts/cert-build/cert-create.sh`，随版本包发布）自签兜底（临时测试用途；部署时由 pytest 部署用例直接运行脚本，产物落脚本所在目录的 `certs/`，不进版本库；私钥 `chmod 600`）。脚本默认会：生成 CA + server 证书 → `kubectl apply` 覆写上面两个 Secret（幂等；CA 文件已存在则复用，保证证书链一致）；运行前需已 `export KUBECONFIG`。
  - 只想拿到证书文件（集群没起 / 没有 kubectl 二进制）：直接运行 `bash <hub 仓>/scripts/cert-build/cert-create.sh`（无 kubectl 时只由 `self-signed-ca-cert.sh` 产出 `certs/{ca.crt,console.crt,console.key,...}`，不碰集群）；集群可用后再跑一次（有 kubectl）即可写入 Secret，或用上面的 `kubectl create secret` 手工创建。
  - 命名空间默认 `sdp-workflow`（可作首个位置参数覆盖）；产物目录可用 `CERTS_DIR` 覆盖。
  - ⚠️ 本脚本生成的 CA 是**本地自签的**：换机 / 重生成会让指纹变化，已经信任过旧 `ca.crt` 的浏览器需要重新信任。

## 设计文档

本组件的设计文档（UI 设计、IA 原型、实现 Story、验收标准等）统一存放在独立的 [`software-distribution-platform-docs`](https://github.com/rouroumaibing/software-distribution-platform-docs) 仓库（单一真源），本仓库只保留指针、不存放设计文档正文。

- 前端设计文档（唯一事实源，IA v3）：[`console/CONSOLE-UI-DESIGN.md`](https://github.com/rouroumaibing/software-distribution-platform-docs/blob/main/console/CONSOLE-UI-DESIGN.md)
- IA v3 可交互原型：[`console/CONSOLE-UI-prototype.html`](https://github.com/rouroumaibing/software-distribution-platform-docs/blob/main/console/CONSOLE-UI-prototype.html)
- 跨组件对齐（整体目标 / 授权模型 G7 / 执行模型）：见 docs 仓库 [`README.md` §5](https://github.com/rouroumaibing/software-distribution-platform-docs/blob/main/README.md)

> 本仓库 `docs/design/README.md` 仅保留一个指针，指向上述统一文档库；设计文档的修改请在 docs 仓库进行。
