import { createCrud } from './crud'
import { unwrapEnvelope, type Envelope } from './http'

export interface Org {
  id: string
  name: string
  slug: string
  createdAt: string
  updatedAt: string
}

export interface ServiceTree {
  id: string
  orgId: string
  name: string
  createdAt: string
}

const crud = createCrud<Org>('/orgs')

export const orgApi = {
  ...crud,
  getServiceTree: (orgId: string) =>
    import('./http').then(({ http }) =>
      http.get<Envelope<ServiceTree>>(`/orgs/${orgId}/service-tree`).then(unwrapEnvelope),
    ),
}
