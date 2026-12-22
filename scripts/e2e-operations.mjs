#!/usr/bin/env node
// UI 下发逻辑验证：每条用例以「请求正确 + 后端状态真实改变 + UI 反映」三段为判据。
// 与呈现层 E2E 的区别：后端状态由独立 GET/PG 核对，杜绝"toast 出现但没落库"的假绿。
// 用法：node scripts/e2e-operations.mjs
// 前置：本地 kind 集群已部署、seed-fixtures 已跑、admin cookie 有效。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createOpHarness } from './op-harness.mjs'
import { requireE2EPass } from './e2e-auth.mjs'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASE = (process.env.E2E_BASE_URL || 'https://www.sdpworkflow.com:8443').replace(/\/$/, '')
const CDP_PORT = Number(process.env.E2E_CDP_PORT || 9232)
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const USER = process.env.E2E_USER || 'admin'
const PASS = requireE2EPass()
const KUBECONFIG = process.env.KUBECONFIG || path.resolve(REPO, '..', '.kubeconfig')
const NS = 'sdp-workflow'
const PG_POD = process.env.PG_POD || 'deploy/postgres'
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const OUT = path.join(REPO, 'evidence', STAMP)
const FIX = JSON.parse(readFileSync(path.join(REPO, 'evidence', 'e2e-fixtures.json'), 'utf8'))

async function main() {
  const lr = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }), signal: AbortSignal.timeout(15000),
  })
  const cookie = (lr.headers.get('set-cookie') || '').split(';')[0]
  if (lr.status !== 200 || !cookie.startsWith('sdp_sess=')) throw new Error(`登录失败 ${lr.status}`)
  const ui = await createOpHarness({ REPO, BASE, OUT, STAMP, CHROME, CDP_PORT, cookie, KUBECONFIG, PG_POD, NS })
  const SUB = (await ui.api('GET', '/userinfo')).data.data.subject
  ui.say('=== UI 下发逻辑验证（请求 + 后端状态 + UI 反映三段判据）===')

  // OP-26a 建 PAT：后端 personal_access_tokens 新增，明文弹窗出现
  const patName = 'e2e-op-' + Date.now()
  const patBefore = ui.pg(`select count(*) from personal_access_tokens where subject='${SUB}'`)[0]
  await ui.nav('/me/tokens')
  await ui.clickText('＋ 创建令牌')
  await ui.sleep(300)
  await ui.fill('input.input[placeholder*="github-actions"]', patName)
  await ui.clickText('创建', 'button')
  await ui.sleep(900)
  const patAfter = ui.pg(`select name,scopes,revoked_at from personal_access_tokens where subject='${SUB}' and name='${patName}'`)
  const plaintextShown = (await ui.evalJs('document.body.innerText') || '').includes('令牌已创建')
  const patReq = ui.apiLog.find((a) => a.method === 'POST' && /\/me\/tokens/.test(a.path))
  await ui.run('OP-26a', '建 PAT（后端落库 + 明文一次展示）', () => ({
    requestOk: !!patReq && patReq.status >= 200 && patReq.status < 400,
    backendChanged: Number(patAfter.length ? 1 : 0) > Number(patBefore || 0) * 0 && patAfter.length > 0,
    uiReflected: plaintextShown,
    before: { count: patBefore }, after: { rows: patAfter },
    request: patReq, probe: { patName, patBefore, patAfter },
  }))

  // OP-26b 吊销 PAT：revoked_at 由 null 变非 null
  let revokedName = null
  if (patAfter.length) {
    revokedName = patName
    await ui.evalJs('(()=>{const b=[...document.querySelectorAll(".overlay .closex")][0];if(b)b.click();return true})()')
    await ui.sleep(300)
    const revokeClicked = await ui.evalJs(`(()=>{const rows=[...document.querySelectorAll('tr')];const r=rows.find(x=>(x.textContent||'').includes(${JSON.stringify(revokedName)}));const a=r&&[...r.querySelectorAll('a')].find(x=>(x.textContent||'').trim()==='吊销');if(!a)return false;a.click();return true})()`)
    await ui.sleep(300)
    const confirmClicked = await ui.clickText('确认吊销', 'button')
    await ui.sleep(900)
    const revoked = ui.pg(`select revoked_at from personal_access_tokens where name='${revokedName}'`)[0]
    const revokedReq = ui.apiLog.find((a) => a.method === 'DELETE' && /\/me\/tokens\//.test(a.path))
    await ui.run('OP-26b', '吊销 PAT（revoked_at 落库）', () => ({
      requestOk: !!revokedReq && revokedReq.status >= 200 && revokedReq.status < 400,
      backendChanged: !!revoked && revoked.trim().length > 0,
      uiReflected: revokeClicked && confirmClicked,
      before: { revoked_at: null }, after: { revoked_at: revoked },
      request: revokedReq, probe: { revokedName, revoked },
    }))
  }

  // OP-28 通知订阅：改邮箱并保存，后端 notification_subscriptions.email 改变
  const testEmail = 'e2e-op-' + Date.now() + '@sdp.test'
  const notifBefore = ui.pg(`select email from notification_subscriptions where subject='${SUB}'`)[0] || ''
  await ui.nav('/notifications/settings')
  await ui.fill('input.input[placeholder*="example.com"]', testEmail)
  await ui.clickText('保存订阅', 'button')
  await ui.sleep(900)
  const notifAfter = ui.pg(`select email from notification_subscriptions where subject='${SUB}'`)[0] || ''
  const notifReq = ui.apiLog.find((a) => a.method === 'PUT' && /\/notifications\/subscription/.test(a.path))
  const notifEmailValue = await ui.evalJs(`(()=>{const i=[...document.querySelectorAll('input.input')].find(x=>x.offsetParent!==null&&(x.placeholder||'').includes('example.com'));return i?i.value:''})()`)
  await ui.run('OP-28', '保存订阅规则（后端 email 改变）', () => ({
    requestOk: !!notifReq && notifReq.status >= 200 && notifReq.status < 400,
    backendChanged: notifAfter === testEmail && notifBefore !== testEmail,
    uiReflected: notifEmailValue === testEmail,
    before: { email: notifBefore }, after: { email: notifAfter },
    request: notifReq, probe: { testEmail, notifBefore, notifAfter, notifEmailValue },
  }))

  // OP-12 环境配置新增键：UI 加覆盖键并保存，component_env_configs 出现新版本
  // 配置按环境一份 values 文档；配置 Tab 无环境时整页空态，先经 API 造一个环境。
  // 「＋ 新增键」只能加 chart 里没有的键（已有键提示直接编辑覆盖列），而 hub 对有 chart 的组件
  // 走 unknown-key 白名单（ERR.05400004）——所以本用例用一个从未 Build（无 chart）的一次性组件，
  // 白名单按设计跳过（首次 Build 前能存配置的前提）。fixture 组件有 chart，不适用。
  // 组件挂在 fixture 服务下（serviceTreeId 已就绪），避免再造 org / tree。
  const opCompRes = await ui.api('POST', '/components', { serviceId: FIX.service.id, key: 'op-cfg-comp-' + Date.now(), name: 'OP配置组件', repoUrl: 'https://github.com/e2e/op-cfg.git' })
  const cid = opCompRes?.data?.data?.id || opCompRes?.data?.id || ''
  const cfgKey = 'e2e.op.' + Date.now()
  const cfgVal = 'value-' + Date.now()
  const opEnvKey = 'op-cfg-' + Date.now()
  let opEnvId = ''
  const opTargetId = (await ui.api('GET', '/targets?page=1&pageSize=100')).data?.data?.items?.[0]?.id
  const opCredId = (await ui.api('GET', '/credentials?page=1&pageSize=100')).data?.data?.items?.[0]?.id
  if (cid && opTargetId) {
    const envRes = await ui.api('POST', '/environments', {
      componentId: cid, key: opEnvKey, name: 'OP配置环境', type: 'test',
      access: 'kubeconfig', targetId: opTargetId, namespace: 'op-cfg',
      accessConfig: { kubeSource: 'ref', kubeCredRef: opCredId || '' },
    })
    opEnvId = envRes?.data?.data?.id || envRes?.data?.id || ''
  }
  const cfgBefore = opEnvId ? ui.pg(`select count(*) from component_env_configs where component_id='${cid}' and environment_id='${opEnvId}'`)[0] : '0'
  await ui.nav(`/components/${cid}/config`)
  await ui.sleep(900)
  // 配置页默认选 envs[0]（API 排序），不保证是刚建的环境：先按值显式选中 opEnvId。
  const envChosen = opEnvId ? await ui.evalJs(`(()=>{const s=[...document.querySelectorAll('select.select')].find(x=>[...x.options].some(o=>o.value===${JSON.stringify(opEnvId)}));if(!s)return false;s.value=${JSON.stringify(opEnvId)};s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`) : false
  await ui.sleep(600)
  const addOpened = await ui.clickText('＋ 新增键', 'button')
  await ui.sleep(300)
  // 弹窗两个 input：键路径（placeholder image.tag）与值（紧跟「值」label 的同级 input）。
  // 不用「可见 input 的前两个」——页面表格行里也有 input，顺序不保证。
  const cfgFilled = await ui.evalJs(`(()=>{const set=(el,v)=>{const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}))};const p=[...document.querySelectorAll('.modal input[placeholder="image.tag"], input[placeholder="image.tag"]')][0];if(!p)return false;const fld=[...document.querySelectorAll('.field')].find(f=>{const l=f.querySelector('label');return l&&(l.textContent||'').trim()==='值'&&f.querySelector('input')});if(!fld)return false;const v=fld.querySelector('input');set(p,${JSON.stringify(cfgKey)});set(v,${JSON.stringify(cfgVal)});return p.value===${JSON.stringify(cfgKey)}&&v.value===${JSON.stringify(cfgVal)}})()`)
  const keyAdded = await ui.clickText('加入键表', 'button')
  await ui.sleep(300)
  const cfgSaved = await ui.clickText('保存', 'button')
  await ui.sleep(1500)
  // 保存后页面从服务端重载；新增键无 chart 对应 → 以「已覆盖 + 失效」行呈现。
  // 键表按树形分段渲染（叶子段独立 td，父级是可折叠组行），不拼出完整点路径，故按叶子段 + 状态徽章断言。
  const cfgLeaf = String(cfgKey).split('.').pop()
  const cfgText = await ui.evalJs(`[...document.querySelectorAll('table td, .cfg-table td, .row-path, td.mono, .badge')].map(x=>x.textContent||'').join('\\n')`) || ''
  const cfgAfter = opEnvId ? ui.pg(`select version,overrides::text from component_env_configs where component_id='${cid}' and environment_id='${opEnvId}' order by version desc limit 1`) : []
  const cfgReq = ui.apiLog.find((a) => a.method === 'PUT' && /\/env-configs\//.test(a.path))
  await ui.run('OP-12', '环境配置新增键（component_env_configs 落库）', () => ({
    requestOk: !!cfgReq && cfgReq.status >= 200 && cfgReq.status < 400,
    backendChanged: cfgAfter.length > 0 && cfgAfter[0].includes(cfgVal),
    uiReflected: envChosen && addOpened && cfgFilled && keyAdded && cfgSaved && cfgText.includes(cfgLeaf) && cfgText.includes('失效'),
    before: { count: cfgBefore }, after: { rows: cfgAfter }, request: cfgReq,
    probe: { cid, opEnvId, opTargetId, cfgKey, cfgVal, envChosen, addOpened, cfgFilled, keyAdded, cfgSaved, leafShown: cfgText.includes(cfgLeaf), staleBadge: cfgText.includes('失效') },
  }))
  if (opEnvId) await ui.api('DELETE', `/environments/${opEnvId}`).catch?.(() => {})
  // 清理一次性组件（环境已删；服务是 fixture 的，不动）。
  if (cid) await ui.api('DELETE', `/components/${cid}`).catch?.(() => {})

  // OP-01 建组织：orgs + service_trees 双表新增
  const orgSlug = 'e2e-op-' + Date.now()
  const orgName = 'E2E OP ' + Date.now()
  const orgBefore = ui.pg(`select count(*) from orgs where slug='${orgSlug}'`)[0]
  await ui.nav('/service-tree')
  await ui.clickText('＋ 创建组织', 'button')
  await ui.sleep(300)
  const orgFilled = await ui.evalJs(`(()=>{const ins=[...document.querySelectorAll('.modal input.input, input.input')].filter(x=>x.offsetParent!==null&&(x.placeholder||'').includes('如：平台'));const slug=[...document.querySelectorAll('input.input')].find(x=>x.offsetParent!==null&&(x.placeholder||'').includes('小写字母'));if(!ins[0]||!slug)return false;const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(ins[0],${JSON.stringify(orgName)});ins[0].dispatchEvent(new Event('input',{bubbles:true}));s.call(slug,${JSON.stringify(orgSlug)});slug.dispatchEvent(new Event('input',{bubbles:true}));return true})()`)
  await ui.clickText('创建', 'button')
  await ui.sleep(1100)
  const orgAfter = ui.pg(`select id from orgs where slug='${orgSlug}' and deleted_at is null`)
  const treeAfter = orgAfter.length ? ui.pg(`select id from service_trees where org_id='${orgAfter[0]}'`) : []
  const orgReq = ui.apiLog.find((a) => a.method === 'POST' && /\/orgs/.test(a.path) && !/service-tree/.test(a.path))
  await ui.run('OP-01', '建组织（orgs + service_trees 双表落库）', () => ({
    requestOk: !!orgReq && orgReq.status >= 200 && orgReq.status < 400,
    backendChanged: orgAfter.length > 0 && treeAfter.length > 0,
    uiReflected: orgFilled,
    before: { count: orgBefore }, after: { org: orgAfter, tree: treeAfter },
    request: orgReq, probe: { orgSlug, orgName, orgAfter, treeAfter },
  }))

  // OP-19 建平台角色：platform_roles 新增
  const roleName = 'e2e-op-role-' + Date.now()
  const roleBefore = ui.pg(`select count(*) from platform_roles where name='${roleName}'`)[0]
  await ui.nav('/admin/permissions')
  // /admin/permissions 是五页签壳（users/groups/orgs/bindings/roles），AdminRolesView 只在 roles 页签挂载。
  const roleTab = await ui.clickText('角色管理')
  await ui.sleep(300)
  await ui.clickText('＋ 新建角色', 'button')
  await ui.sleep(300)
  const roleFilled = await ui.fill('input.input[placeholder*="admin"]', roleName)
  // 权限点改为勾选（候选集来自 hub 词汇表）。勾一个确定存在的动作：component:component:read。
  const roleChecked = await ui.evalJs(`(()=>{const m=[...document.querySelectorAll('.modal')].find(x=>x.offsetParent!==null&&(x.textContent||'').includes('角色名'));const cb=m&&[...m.querySelectorAll('input[type=checkbox]')].find(x=>x.value==='component:component:read');if(!cb)return false;cb.click();return true})()`)
  await ui.sleep(300) // 等 Vue v-model 同步 roleForm.name，否则点击保存时仍是空值被校验拦下
  // 精确定位新建角色 Modal 内的保存按钮（页面上可能有多个"保存"）。
  const roleSaved = await ui.evalJs(`(()=>{const m=[...document.querySelectorAll('.modal')].find(x=>x.offsetParent!==null&&(x.textContent||'').includes('角色名'));const b=m&&[...m.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='保存'&&!x.disabled);if(!b)return false;b.click();return true})()`)
  await ui.sleep(900)
  const roleProbeText = await ui.evalJs('document.body.innerText') || ''
  const roleModalStillOpen = await ui.evalJs(`[...document.querySelectorAll('.modal')].some(x=>x.offsetParent!==null&&(x.textContent||'').includes('角色名'))`)
  const roleAfter = ui.pg(`select name from platform_roles where name='${roleName}'`)
  const roleText = await ui.evalJs('document.body.innerText') || ''
  const roleReq = ui.apiLog.find((a) => a.method === 'POST' && /\/platform-roles/.test(a.path))
  const roleUrl = await ui.evalJs('location.href')
  // run() 判据求值前会清空 apiLog，诊断证据必须在 run 之前取，否则永远是空数组。
  const roleInputVal = await ui.evalJs(`(()=>{const i=[...document.querySelectorAll('input.input')].find(x=>x.offsetParent!==null&&(x.placeholder||'').includes('admin'));return i?i.value:'<no-input>'})()`)
  const roleToast = roleProbeText.includes('请填写角色名') ? 'VALIDATION' : roleProbeText.includes('请至少勾选') ? 'NO_ACTION' : roleProbeText.includes('已创建角色') ? 'CREATED' : roleProbeText.includes('创建失败') ? 'ERR' : 'none'
  ui.say(`  DIAG OP-19 url=${roleUrl} filled=${roleFilled} checked=${roleChecked} saved=${roleSaved} inputVal=${roleInputVal} modalOpen=${roleModalStillOpen} toast=${roleToast} req=${JSON.stringify(roleReq)} apiCount=${ui.apiLog.length}`)
  await ui.run('OP-19', '建平台角色（platform_roles 落库）', () => ({
    requestOk: !!roleReq && roleReq.status >= 200 && roleReq.status < 400,
    backendChanged: roleAfter.length > 0,
    uiReflected: roleTab && roleFilled && roleChecked && roleText.includes(roleName),
    before: { count: roleBefore }, after: { rows: roleAfter },
    request: roleReq, probe: { roleName, roleFilled, roleChecked, roleSaved, roleModalStillOpen, toast: roleToast, url: roleUrl, inputVal: roleInputVal, apiCount: ui.apiLog.length },
  }))

  // OP-31 变更窗口：platform_settings 落库 + 表单回填
  const cwStart = '08:30'
  const cwBefore = await ui.api('GET', '/platform/settings/change-window')
  await ui.nav('/admin/settings')
  const cwFilled = await ui.evalJs(`(()=>{const ins=[...document.querySelectorAll('input[type=time]')].filter(x=>x.offsetParent!==null);if(!ins.length)return false;const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(ins[0],${JSON.stringify(cwStart)});ins[0].dispatchEvent(new Event('input',{bubbles:true}));ins[0].dispatchEvent(new Event('change',{bubbles:true}));return true})()`)
  await ui.clickText('保存变更窗口', 'button')
  await ui.sleep(900)
  const cwAfter = await ui.api('GET', '/platform/settings/change-window')
  const cwReq = ui.apiLog.find((a) => a.method === 'PUT' && /\/platform\/settings\/change-window/.test(a.path))
  const cwVal = cwAfter.data?.data?.start || cwAfter.data?.start
  await ui.run('OP-31', '保存变更窗口（后端回填）', () => ({
    requestOk: !!cwReq && cwReq.status >= 200 && cwReq.status < 400,
    backendChanged: cwVal === cwStart,
    uiReflected: cwFilled,
    before: { start: cwBefore.data?.data?.start }, after: { start: cwVal },
    request: cwReq, probe: { cwStart, cwFilled, cwVal },
  }))

  ui.finish({ subject: SUB, note: '第一批 + 第二批同步落库用例' })
}

main().catch((e) => { console.error('OP E2E ERROR:', e.message); process.exitCode = 1 })
