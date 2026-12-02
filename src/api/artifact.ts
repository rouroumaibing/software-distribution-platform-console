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

  // 统一下载入口直接跟随响应（不再先取 URL 再跳转）：对象存储后端 302 到
  // 预签名 URL（XHR 自动跟随）；文件系统后端由 hub 流式回传二进制
  // （Content-Disposition attachment）。凭据只在 XHR 里，浏览器直接打开
  // 链接拿不到鉴权头，所以以 blob 接收后触发保存。
  download: async (id: string): Promise<void> => {
    const r = await http.get<Blob>(`/artifacts/${id}/download`, { responseType: 'blob' })
    const blob = new Blob([r.data])
    const cd = (r.headers['content-disposition'] as string | undefined) || ''
    let filename = 'artifact'
    const utf8 = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(cd)
    const plain = /filename="?([^";]+)"?/i.exec(cd)
    try {
      if (utf8) filename = decodeURIComponent(utf8[1].trim())
      else if (plain) filename = plain[1].trim()
    } catch {
      // 保持默认文件名
    }
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  },

  remove: (id: string) => http.delete(`/artifacts/${id}`),
}
