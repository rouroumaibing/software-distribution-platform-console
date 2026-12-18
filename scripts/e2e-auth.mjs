// E2E 凭据的唯一读取点（console E2E 口令治理）。
//
// 规则：E2E 口令一律来自环境变量，脚本内不保留任何默认值。
// 此前 9 个脚本各自 `process.env.E2E_PASS || '<默认口令>'`，默认值与
// 集群 admin 初始口令同值并随仓库入库——任何拿到仓库的人都能登进
// 用默认口令部署的环境。现在未设置即抛错退出，错误信息只说明去哪里取，
// 不回显任何口令。
//
// 校验是惰性的（函数调用时才检查），因为 e2e-verify 的 local 模式走认证
// 旁路、根本不需要口令；各脚本在真正要登录前调用一次即可。
//
// 取口令的两种方式（任选）：
//   export E2E_PASS="$(kubectl -n sdp-workflow get secret sdp-platform-secrets \
//     -o jsonpath='{.data.admin-password}' | base64 -d)"
//   E2E_PASS=... node scripts/e2e-flows.mjs

function required(name) {
  const v = process.env[name]
  if (!v) {
    throw new Error(
      `${name} 未设置。E2E 不再内置默认口令；请从集群 secret 读取后通过环境变量传入，` +
        `例如 kubectl -n sdp-workflow get secret sdp-platform-secrets ` +
        `-o jsonpath='{.data.admin-password}' | base64 -d`,
    )
  }
  return v
}

/** 管理员口令（E2E_PASS）。未设置即抛错。 */
export function requireE2EPass() {
  return required('E2E_PASS')
}

/** 只读视图账号口令（E2E_VIEWER_PASS，e2e-guards 用）。未设置即抛错。 */
export function requireViewerPass() {
  return required('E2E_VIEWER_PASS')
}
