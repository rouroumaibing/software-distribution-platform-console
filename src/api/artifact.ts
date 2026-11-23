import { http, unwrapEnvelope, type Envelope } from './http'
import { createCrud, type CrudListOptions } from './crud'

export interface Artifact {
  id: string
  componentId: string
  pipelineRunId?: string
  taskRunId?: string
  version: string
  artifactType: 'image' | 'binary' | 'archive' | 'generic'
  storageKey: string
  sizeBytes?: number
  checksum?: string
  commitSha?: string
  expiresAt?: string
  createdAt: string
  // §6.2 安全与合规字段（S-2 双通道：外部扫描器经 scan-result 回写）
  scanStatus?: 'unscanned' | 'scanning' | 'scanned'
  signed?: boolean
  signature?: string
  sbomSummary?: string
  sevCritical?: number
  sevHigh?: number
  sevMedium?: number
  sevLow?: number
}

export interface ArtifactSearchFilter {
  version?: string
  name?: string
  componentId?: string
  type?: string
  since?: string
  until?: string
  scanStatus?: string
  signed?: string
  page?: number
  pageSize?: number
}

export interface ArtifactListOptions extends CrudListOptions {
  componentId?: string
}

// search 的额外 total 与 data 同级，作为信封扩展字段声明。
export interface ArtifactSearchEnvelope extends Envelope<Artifact[]> {
  total: number
}

const crud = createCrud<Artifact>('/artifacts')

export const artifactApi = {
  ...crud,
  list: (options: ArtifactListOptions = {}) =>
    crud.list(
      options.componentId
        ? { ...options, path: `/components/${options.componentId}/artifacts` }
        : options,
    ),

  // §6.2 跨组件检索（服务树第二视图数据源）
  search: (f: ArtifactSearchFilter) =>
    http.get<ArtifactSearchEnvelope>('/artifacts', { params: f }).then((r) => r.data),

  get: (id: string) => http.get<Envelope<Artifact>>(`/artifacts/${id}`).then(unwrapEnvelope),

  // 后端返回的是一个短时效的签名 URL,不是直接把文件流给前端。
  getDownloadUrl: (id: string) =>
    http.get<Envelope<{ url: string }>>(`/artifacts/${id}/download`).then((r) => r.data.data.url),

  remove: (id: string) => http.delete(`/artifacts/${id}`),
}
