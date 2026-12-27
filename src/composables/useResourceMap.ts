// 资源索引：把「Service / 组件 / 流水线」摊平成全局列表。
// 两个消费方共用这一次遍历结果：
//   1) 运行中心（`RunCenterShell.vue`）—— 用 `pipelines` 当发布视图的 kind 过滤数据源；
//   2) 全局搜索 ⌘K 浮层（`useGlobalSearch.ts`）—— 用 `services` / `components` / `pipelines` 当命中池。
//
// 流水线与组件均直连全局真端点（P0-2：hub `GET /pipelines` / `GET /components`），
// 不走「组织→服务→组件」嵌套遍历（A 节：不做前端聚合）。Service 索引仍按 org
// 逐层取（搜索池需要 ServiceRef 的 orgName），组件的 orgName / serviceName 由 hub
// 在 `GET /components` 里 JOIN 好返回。
import { orgApi } from '@/api/org'
import { catalogApi } from '@/api/catalog'
import { componentApi } from '@/api/component'
import { pipelineApi, type Pipeline } from '@/api/pipeline'

export interface PipelineRef {
  pipelineId: string
  pipelineName: string
  componentId: string
  componentName: string
  /** 运行中心的「发布」视图 = kind==='release' 的运行。 */
  kind: Pipeline['kind']
  version: number
  /** 所属路径（组织 / 服务），搜索浮层展示用（§5.3 每行带所属路径）。 */
  orgName: string
  serviceName: string
}

export interface ServiceRef {
  serviceId: string
  serviceName: string
  serviceKey: string
  orgName: string
}

export interface ComponentRef {
  componentId: string
  componentName: string
  componentKey: string
  orgName: string
  serviceName: string
}

export interface ResourceIndex {
  /** 全服务树的流水线（按 组织 → 服务 → 组件 顺序摊平，可直接当列表用）。 */
  pipelines: PipelineRef[]
  /** 运行记录只带 pipelineId，展示时用它补组件/流水线名。 */
  byPipelineId: Map<string, PipelineRef>
  /** 搜索池：全部 Service。 */
  services: ServiceRef[]
  /** 搜索池：全部组件。 */
  components: ComponentRef[]
}

export function emptyResourceIndex(): ResourceIndex {
  return { pipelines: [], byPipelineId: new Map(), services: [], components: [] }
}

/** 单层拉取上限：与各页列表一致。M1 规模下够用；真超了要改成翻页遍历。 */
const PAGE = { page: 1, pageSize: 100 }

export async function buildResourceIndex(): Promise<ResourceIndex> {
  const pipelines: PipelineRef[] = []
  const services: ServiceRef[] = []
  const components: ComponentRef[] = []
  const byPipelineId = new Map<string, PipelineRef>()

  // 组件：一次全局拉取，orgName / serviceName 由 hub JOIN 好返回。
  // 与流水线列表并行发起——两者互不依赖。
  const [compRows, pls] = await Promise.all([
    componentApi.listAll().catch(() => undefined),
    pipelineApi.list(PAGE).catch(() => undefined),
  ])

  // componentId → 名称/路径，流水线列表只带 componentId，展示名从这里补。
  const componentById = new Map<string, ComponentRef>()
  for (const c of compRows ?? []) {
    const ref: ComponentRef = {
      componentId: c.id,
      componentName: c.name,
      componentKey: c.key,
      orgName: c.orgName,
      serviceName: c.serviceName,
    }
    components.push(ref)
    componentById.set(c.id, ref)
  }

  // Service 索引：仅搜索池消费（ServiceRef 带 serviceKey / orgName），按 org 逐层取。
  // 与组件 / 流水线并行；单层失败只丢该 org 的 service，不影响其他索引。
  const orgs = await orgApi.list(PAGE).catch(() => ({ items: [], total: 0 }))
  await Promise.all(
    orgs.items.map(async (o) => {
      const tree = await orgApi.getServiceTree(o.id).catch(() => undefined)
      if (!tree) return
      const svcPage = await catalogApi.list({ ...PAGE, serviceTreeId: tree.id }).catch(() => undefined)
      if (!svcPage) return
      for (const s of svcPage.items) {
        services.push({ serviceId: s.id, serviceName: s.name, serviceKey: s.key, orgName: o.name })
      }
    }),
  )

  for (const p of pls?.items ?? []) {
    const c = componentById.get(p.componentId)
    const ref: PipelineRef = {
      pipelineId: p.id,
      pipelineName: p.name,
      componentId: p.componentId,
      componentName: c?.componentName ?? '—',
      kind: p.kind,
      version: p.version,
      orgName: c?.orgName ?? '—',
      serviceName: c?.serviceName ?? '—',
    }
    pipelines.push(ref)
    byPipelineId.set(p.id, ref)
  }

  return { pipelines, byPipelineId, services, components }
}
