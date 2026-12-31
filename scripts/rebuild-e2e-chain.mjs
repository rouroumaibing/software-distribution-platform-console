#!/usr/bin/env node
// Rebuild the e2e org → service group → service → component → environment chain on a
// fresh hub and update evidence/e2e-fixtures.json. Every step goes through the API
// so component-level RBAC bindings are created by the owner auto-bind path
// (hub only seeds platform-level bindings at startup — hub#29 lesson).
// 服务树的根是服务群（shared/features/service-group.md §0）：组织只是隔离边界，
// 服务 / 组件不携带组织字段：归属经服务群的 orgId 继承。
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(process.argv[2] || '.')
const BASE = (process.env.E2E_BASE_URL || 'https://www.sdpworkflow.com').replace(/\/$/, '')
const PASS = process.env.E2E_PASS
const KUBE_CRED_REF = process.env.KUBE_CRED_REF
if (!PASS || !KUBE_CRED_REF) { console.error('E2E_PASS and KUBE_CRED_REF are required'); process.exit(1) }
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

const FIX_PATH = path.join(REPO, 'evidence', 'e2e-fixtures.json')
const FIX = fs.existsSync(FIX_PATH) ? JSON.parse(fs.readFileSync(FIX_PATH, 'utf8')) : {}

let cookie = null
async function login() {
  const r = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASS }), signal: AbortSignal.timeout(15000),
  })
  cookie = (r.headers.get('set-cookie') || '').split(';')[0]
  if (r.status !== 200 || !cookie.startsWith('sdp_sess=')) throw new Error(`login failed: ${r.status}`)
}
async function api(method, p, body) {
  const r = await fetch(`${BASE}/api/v1${p}`, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  const text = await r.text()
  let j
  try { j = JSON.parse(text) } catch { j = { raw: text } }
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}: ${text.slice(0, 300)}`)
  return j?.data ?? j
}

const unwrapList = (v) => (Array.isArray(v) ? v : v?.items || [])

await login()

// ---- org (the default org exists after bootstrap; reuse by slug) ----
const orgs = unwrapList(await api('GET', '/orgs?pageSize=100'))
let org = orgs.find((o) => o.slug === 'default') || orgs[0]
if (!org) org = await api('POST', '/orgs', { slug: 'e2e', name: 'E2E Org' })

// ---- service group (several per org; reuse the seeded one) + service ----
const groups = unwrapList(await api('GET', `/service-groups?orgId=${org.id}`))
let group = groups[0]
if (!group) group = await api('POST', '/service-groups', { name: 'E2E Group', orgId: org.id })
const services = unwrapList(await api('GET', `/service-groups/${group.id}/services`))
let svc = services[0]
if (!svc) svc = await api('POST', '/services', { name: 'e2e-service', key: 'e2e-service', serviceGroupId: group.id })

// ---- component (owner auto-binds component roles on create; org inherited from group) ----
const comps = unwrapList(await api('GET', `/services/${svc.id}/components`))
let comp = comps.find((c) => c.key === 'pr2-cmp')
if (!comp) {
  comp = await api('POST', '/components', { serviceId: svc.id, key: 'pr2-cmp', name: 'PR2 Component' })
}

// ---- environment (kubeconfig access, kubeCredRef required by exec) ----
const envs = unwrapList(await api('GET', `/environments?orgId=${org.id}&pageSize=100`))
let env = envs.find((e) => e.key === 'pr2-env')
const envBody = {
  orgId: org.id, componentId: comp.id, key: 'pr2-env', name: 'PR2 Env',
  type: 'test', access: 'kubeconfig', namespace: 'default',
  accessConfig: { kubeSource: 'manual', kubeCredRef: KUBE_CRED_REF, kubeDefaultNS: 'default' },
}
if (!env) env = await api('POST', '/environments', envBody)
else {
  env = await api('PUT', `/environments/${env.id}`, { ...envBody, id: env.id })
}

FIX.seededAt = new Date().toISOString()
FIX.org = { id: org.id, slug: org.slug, name: org.name }
FIX.serviceGroup = { id: group.id, name: group.name }
FIX.service = { id: svc.id }
FIX.component = { id: comp.id, key: comp.key, name: comp.name }
FIX.environment = { id: env.id, key: env.key, name: env.name }
fs.writeFileSync(FIX_PATH, JSON.stringify(FIX, null, 2) + '\n')
console.log(JSON.stringify({ org: FIX.org, serviceGroup: FIX.serviceGroup, service: FIX.service, component: FIX.component, environment: FIX.environment }, null, 2))
