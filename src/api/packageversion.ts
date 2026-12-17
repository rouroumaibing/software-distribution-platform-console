// 平台包版本矩阵（§9.10）：hub 的 GET /package-versions 端点。
// 返回 console / hub 两个**部署时**版本（chart 从 versions.yaml 渲染进
// package-versions ConfigMap 注入 hub pod，dev 模式无 CM 时报 "dev"）。
// 无 DB 访问 —— 它是部署时常量，不是可变运行时状态。
// runner 键已随 runner 仓下线批次移除（hub issue #38）。
import { http, unwrapEnvelope, type Envelope } from './http'

export interface PackageVersions {
  console: string
  hub: string
}

export const packageVersionApi = {
  get: () => http.get<Envelope<PackageVersions>>('/package-versions').then(unwrapEnvelope),
}
