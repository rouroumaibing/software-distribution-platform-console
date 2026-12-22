// 平台权限 UI 纯逻辑（utils/permission.ts）契约冒烟。
// 跑法：pnpm test:platform-perm（或 node scripts/platform-perm-smoke.mjs）。
//
// 与 pipeline / service-tree / theme-and-search 同一手法：直接 import 源码 .ts
// （Node ≥22.18 原生类型剥离），测出厂代码本身，防止契约回退。
//
// hub 不存用户表、控制台没有用户目录（ACCOUNT-PERMISSION-MODEL §2.2 /
// ACCOUNT-PERMISSION-DECISIONS §3.5），所以本文件的断言约束为：主体显示
// 只显示真值、并挡住必然绑定不上的输入（不做「补全成张三（z@sdp.io）」式假名）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  formatExpiryISO,
  groupVocabulary,
  isBuiltinRole,
  isAllOrgMembership,
  isDefaultAdminGroup,
  isDefaultAdminMembership,
  isDefaultOrg,
  isDefaultPlatformBinding,
  normalizeSubjects,
  parseActions,
  subjectInputHint,
  subjectLabel,
  validateSubjectInput,
} from '../src/utils/permission.ts'
import { apiErrorMessage } from '../src/utils/httpError.ts'

let pass = 0
const cases = []
function check(name, fn) {
  try {
    fn()
    cases.push(`  ✓ ${name}`)
    pass++
  } catch (e) {
    cases.push(`  ✗ ${name}\n      ${e.message}`)
  }
}

// parseActions：换行 / 逗号 / 空格 混合，去空白、去空项。
check('parseActions 混合分隔', () => {
  assert.deepEqual(parseActions('a, b\nc  d'), ['a', 'b', 'c', 'd'])
})
check('parseActions 中文逗号', () => {
  assert.deepEqual(parseActions('平台:读，平台:写'), ['平台:读', '平台:写'])
})
check('parseActions 全空白 -> []', () => {
  assert.deepEqual(parseActions('   \n  '), [])
})
check('parseActions 空输入不崩', () => {
  assert.deepEqual(parseActions(''), [])
  assert.deepEqual(parseActions(undefined), [])
})

// formatExpiryISO：datetime-local 的 "YYYY-MM-DDTHH:mm" 必须补成 RFC3339（带秒 + Z），
// 否则 Go time.Time 反序列化会 400。这是真实踩坑点，必须钉住。
check('formatExpiryISO 空串 -> null', () => {
  assert.equal(formatExpiryISO(''), null)
  assert.equal(formatExpiryISO(undefined), null)
})
check('formatExpiryISO 转成 RFC3339 带 Z', () => {
  const iso = formatExpiryISO('2026-09-23T10:30')
  assert.ok(iso !== null)
  assert.ok(iso.endsWith('Z'), `期望以 Z 结尾，实际 ${iso}`)
  assert.ok(iso.includes(':30:00'), `期望含秒，实际 ${iso}`)
  // 能原样解析回同一个时刻
  assert.equal(new Date(iso).toISOString(), iso)
})
check('formatExpiryISO 非法值 -> null', () => {
  assert.equal(formatExpiryISO('not-a-date'), null)
})

// subjectLabel：组带前缀；用户**原样显示 sub**（没有目录可查姓名/邮箱）；
// 空值给占位符。这里刻意断言「不补全」——D3 之前那种 `张三（z@sdp.io）`
// 需要 users 表，表已经不存在了。
check('subjectLabel 组带前缀', () => {
  assert.equal(subjectLabel({ subjectType: 'group', subjectId: '/admin' }), '组：/admin')
})
check('subjectLabel 用户原样显示 sub，不截断不补名', () => {
  const sub = '3f2a7c81-9d4e-4f0b-8a11-2c3d4e5f6a7b'
  assert.equal(subjectLabel({ subjectType: 'user', subjectId: sub }), sub)
})
check('subjectLabel 缺失 -> 占位符', () => {
  assert.equal(subjectLabel({ subjectType: 'user' }), '—')
  assert.equal(subjectLabel({}), '—')
  assert.equal(subjectLabel({ subjectType: 'user', subjectId: '   ' }), '—')
})

// normalizeSubjects：绑定表派生候选（(b′) 的列表来源），去重 + 分类排序。
check('normalizeSubjects 去重并区分类型', () => {
  const got = normalizeSubjects([
    { subjectType: 'user', subjectId: 'sub-b' },
    { subjectType: 'user', subjectId: 'sub-a' },
    { subjectType: 'user', subjectId: 'sub-b' },
    { subjectType: 'group', subjectId: '/admin' },
    { subjectType: 'user', subjectId: '  ' },
    {},
  ])
  assert.deepEqual(got, [
    { subjectType: 'group', subjectId: '/admin' },
    { subjectType: 'user', subjectId: 'sub-a' },
    { subjectType: 'user', subjectId: 'sub-b' },
  ])
})
check('normalizeSubjects 空输入 -> []', () => {
  assert.deepEqual(normalizeSubjects([]), [])
})

// validateSubjectInput：只挡「必然绑定不上」的输入。
check('validateSubjectInput 空值按类型给不同文案', () => {
  assert.ok(validateSubjectInput('user', ''))
  assert.ok(validateSubjectInput('group', '   '))
})
check('validateSubjectInput 含空白一律拒绝', () => {
  assert.ok(validateSubjectInput('user', 'sub with space'))
  assert.ok(validateSubjectInput('group', '/sdp admin'))
})
check('validateSubjectInput 组必须带前导斜杠（§5.3 full.path）', () => {
  assert.ok(validateSubjectInput('group', 'admin'))
  assert.equal(validateSubjectInput('group', '/admin'), null)
})
check('validateSubjectInput 用户 sub 不强制 uuid（IdP 可变）', () => {
  assert.equal(validateSubjectInput('user', 'not-a-uuid-but-allowed'), null)
})

// subjectInputHint：非阻塞提醒。
check('subjectInputHint 用户非 uuid 时提醒', () => {
  assert.ok(subjectInputHint('user', 'zhang.san'))
  assert.equal(subjectInputHint('user', '3f2a7c81-9d4e-4f0b-8a11-2c3d4e5f6a7b'), null)
})
check('subjectInputHint 组只有斜杠时提醒', () => {
  assert.ok(subjectInputHint('group', '/'))
  assert.equal(subjectInputHint('group', '/admin'), null)
})
check('subjectInputHint 空输入不提醒', () => {
  assert.equal(subjectInputHint('user', ''), null)
})

// apiErrorMessage：结构化 reasons 优先（409 删除被拒的展示源）。
check('apiErrorMessage 优先 reasons', () => {
  assert.equal(apiErrorMessage({ response: { data: { reasons: ['a', 'b'] } } }), 'a、b')
})
check('apiErrorMessage 退化到 error / message', () => {
  assert.equal(apiErrorMessage({ response: { data: { error: 'boom' } } }), 'boom')
  assert.equal(apiErrorMessage({ message: 'network' }), 'network')
  assert.equal(apiErrorMessage(undefined), '操作失败')
})

// 用户/组删除入口契约（ui-05 §7.14 M1 的生命周期收口）：API 路径 + 确认门 +
// /org: 只读，靠源码文本钉死（这些是拼错即静默失效的字符串，编译不报错）。
const apiSrc = readFileSync(new URL('../src/api/permission.ts', import.meta.url), 'utf8')
const orgApiSrc = readFileSync(new URL('../src/api/org.ts', import.meta.url), 'utf8')
const dirSrc = readFileSync(new URL('../src/views/admin/AdminDirectoryView.vue', import.meta.url), 'utf8')
check('directoryApi.users.remove 打 DELETE /keycloak/users/:id', () => {
  assert.match(apiSrc, /remove:\s*\(id:\s*string\)\s*=>\s*http\.delete\(`\/keycloak\/users\/\$\{id\}`\)/)
})
check('directoryApi.groups.remove 打 DELETE /keycloak/groups/:id', () => {
  assert.match(apiSrc, /remove:\s*\(id:\s*string\)\s*=>\s*http\.delete\(`\/keycloak\/groups\/\$\{id\}`\)/)
})
check('删除确认门：输入名逐字匹配前禁用确认按钮', () => {
  assert.match(dirSrc, /:disabled="!deleteNameMatches\(\)/)
  assert.match(dirSrc, /deleteConfirmInput\.value\.trim\(\) === \(t\.kind === 'user' \? t\.item\.username : t\.item\.name\)/)
})
check('404 幂等：isAxiosStatus(e, 404) 视为已删除', () => {
  assert.match(dirSrc, /isAxiosStatus\(e, 404\)/)
})
check('组织载体组不渲染删除入口', () => {
  // 组织载体组已不再由 hub 建 Keycloak 组；isOrgCarrier 只保护存量 legacy
  // /org: 前缀组（ACCESS-CONTROL §3：归属关系在 hub org_members）。
  assert.match(dirSrc, /const isOrgCarrier = \(g: KCGroup\) => g\.path\.startsWith\('\/org:'\)/)
  assert.match(dirSrc, /v-if="!isOrgCarrier\(g\) && !isDefaultAdminGroup\(g\)"[\s\S]*?@click="openDelete/)
  assert.match(dirSrc, /v-else-if="isDefaultAdminGroup\(g\)"[\s\S]*?title="默认 admin 组由系统管理，不可删除"/)
})
check('组织归属：列表展示 + 绑定弹窗走 org-memberships API', () => {
  assert.match(dirSrc, /orgMembershipApi\.list\(\)/)
  assert.match(dirSrc, /orgMembershipApi\.bind\(\{[\s\S]*?subjectType: t\.kind, subjectId: t\.id/)
  assert.match(dirSrc, /orgMembershipApi\.unbind\(m\.id\)/)
  assert.match(dirSrc, /subjectOrgs\('user', u\.id\)/)
  assert.match(dirSrc, /subjectOrgs\('group', g\.path\)/)
  assert.match(orgApiSrc, /list: \(\) => http\.get<Envelope<OrgMembership\[\]>>\('\/org-memberships'\)/)
})

// 三类系统默认实体不可删：判定函数（直测源码 .ts）+ 三处 view 的置灰落点。
check('isDefaultOrg 只认 slug=default', () => {
  assert.equal(isDefaultOrg({ slug: 'default' }), true)
  assert.equal(isDefaultOrg({ slug: 'rnd-center' }), false)
  assert.equal(isDefaultOrg({}), false)
})
check('isDefaultAdminGroup 只认 /admin', () => {
  assert.equal(isDefaultAdminGroup({ path: '/admin' }), true)
  assert.equal(isDefaultAdminGroup({ path: '/team-a' }), false)
  assert.equal(isDefaultAdminGroup({ path: '/admins' }), false)
  assert.equal(isDefaultAdminGroup({}), false)
})
check('isDefaultPlatformBinding 只认 group + /admin', () => {
  assert.equal(isDefaultPlatformBinding({ subjectType: 'group', subjectId: '/admin' }), true)
  assert.equal(isDefaultPlatformBinding({ subjectType: 'group', subjectId: '/team-a' }), false)
  assert.equal(isDefaultPlatformBinding({ subjectType: 'user', subjectId: '/admin' }), false)
  assert.equal(isDefaultPlatformBinding({}), false)
})
check('AdminOrgsView 默认组织删除置灰且 openDelete 守卫', () => {
  const src = readFileSync(new URL('../src/views/admin/AdminOrgsView.vue', import.meta.url), 'utf8')
  assert.match(src, /v-if="!isDefaultOrg\(o\)"[\s\S]*?@click="openDelete\(o\)"/)
  assert.match(src, /v-else[\s\S]*?class="link-disabled"[\s\S]*?title="默认组织由系统管理，不可删除"/)
  assert.match(src, /function openDelete\(o: Org\) \{\s*if \(isDefaultOrg\(o\)\) return/)
})
check('AdminBindingsView 默认绑定解绑置灰且 removeBinding 守卫', () => {
  const src = readFileSync(new URL('../src/views/admin/AdminBindingsView.vue', import.meta.url), 'utf8')
  assert.match(src, /v-if="!isDefaultPlatformBinding\(b\)"[\s\S]*?@click="removeBinding\(b\.id\)"/)
  assert.match(src, /v-else[\s\S]*?class="link-disabled"[\s\S]*?title="默认 admin 平台绑定由系统管理，不可解绑"/)
  assert.match(src, /if \(target && isDefaultPlatformBinding\(target\)\) return/)
})

// 默认实体的两类成员关系同样不可变：/admin 组成员不可移出，bootstrap 组织归属
// 不可移除。hub 侧分别由 assertMutableGroup / OrgMemberService.Unbind 挡 403。
check('isDefaultAdminMembership 只认 group + /admin + default/all-org + admin', () => {
  // orgId 存在 = 显式组织行；orgId 缺失 = all-org 作用域行（ORG-ALL-SCOPE §2）。
  const anchor = { subjectType: 'group', subjectId: '/admin', orgId: '0f0e-uuid', orgSlug: 'default', role: 'admin' }
  assert.equal(isDefaultAdminMembership(anchor), true)
  assert.equal(isDefaultAdminMembership({ ...anchor, orgSlug: 'rnd-center' }), false)
  assert.equal(isDefaultAdminMembership({ ...anchor, role: 'member' }), false)
  assert.equal(isDefaultAdminMembership({ ...anchor, subjectType: 'user' }), false)
  assert.equal(isDefaultAdminMembership({ ...anchor, subjectId: '/team-a' }), false)
  assert.equal(isDefaultAdminMembership({}), false)
  // all-org 锚点：group /admin + admin 角色 + orgId 缺失。
  assert.equal(isDefaultAdminMembership({ subjectType: 'group', subjectId: '/admin', role: 'admin' }), true)
  assert.equal(isDefaultAdminMembership({ subjectType: 'group', subjectId: '/team-a', role: 'admin' }), false)
})
check('isAllOrgMembership 只认 orgId 缺失的归属行', () => {
  assert.equal(isAllOrgMembership({}), true)
  assert.equal(isAllOrgMembership({ orgId: '' }), true)
  assert.equal(isAllOrgMembership({ orgId: '0f0e-uuid' }), false)
})
check('AdminDirectoryView 归属显示 All（全部组织）且锚点复用同一守卫', () => {
  const src = readFileSync(new URL('../src/views/admin/AdminDirectoryView.vue', import.meta.url), 'utf8')
  // 三处渲染入口：用户列表、用户组列表、组织归属弹窗。
  assert.match(src, /isAllOrgMembership\(m\) \? 'All（全部组织）' : m\.orgName/)
  assert.match(src, /isAllOrgMembership\(m\) \? 'All（全部组织）' : `\$\{m\.orgName\}（\$\{m\.orgSlug\}）`/)
})
check('AdminDirectoryView 创建用户/组弹窗选组织且默认 default', () => {
  const src = readFileSync(new URL('../src/views/admin/AdminDirectoryView.vue', import.meta.url), 'utf8')
  // 默认值来源：slug === 'default' 的组织。
  assert.match(src, /const defaultOrgId = computed\(\(\) => orgs\.value\.find\(\(o\) => o\.slug === 'default'\)\?\.id \?\? ''\)/)
  // 两个弹窗都绑定组织下拉并在打开时预置默认组织。
  assert.match(src, /<select v-model="userForm\.orgId" class="input">/)
  assert.match(src, /<select v-model="groupForm\.orgId" class="input">/)
  assert.match(src, /userForm\.orgId = defaultOrgId\.value/)
  assert.match(src, /groupForm\.orgId = defaultOrgId\.value/)
  // 创建成功即落组织归属（用户按 id、组按 path，与 Bind API 的主体口径一致）。
  assert.match(src, /orgId: userForm\.orgId, subjectType: 'user', subjectId: created\.id, role: 'member',/)
  assert.match(src, /orgId: groupForm\.orgId, subjectType: 'group', subjectId: created\.path, role: 'member',/)
})
check('AdminDirectoryView 默认 admin 组成员移出置灰且 removeMember 守卫', () => {
  const src = readFileSync(new URL('../src/views/admin/AdminDirectoryView.vue', import.meta.url), 'utf8')
  assert.match(src, /isDefaultAdminGroup, isDefaultAdminMembership/)
  assert.match(src, /if \(!g \|\| isDefaultAdminGroup\(g\)\) return/)
  assert.match(src, /<a v-if="!isDefaultAdminGroup\(membersGroup!\)"[\s\S]*?@click="removeMember\(u\)">移出<\/a>/)
  assert.match(src, /<span v-else class="link-disabled" title="默认 admin 组成员由系统管理，不可移出">移出<\/span>/)
})
check('AdminDirectoryView 默认管理员归属移除置灰且 removeOrgBinding 守卫', () => {
  const src = readFileSync(new URL('../src/views/admin/AdminDirectoryView.vue', import.meta.url), 'utf8')
  assert.match(src, /if \(isDefaultAdminMembership\(m\)\) return/)
  assert.match(src, /<a v-if="!isDefaultAdminMembership\(m\)"[\s\S]*?@click="removeOrgBinding\(m\)">移除<\/a>/)
  assert.match(src, /<span v-else class="link-disabled" title="默认管理员归属由系统管理，不可移除">移除<\/span>/)
})

// 审批策略编辑入口契约（N4）：PUT /components/:id/approval-policies 的 UI 落点 +
// 组件详情 tab 注册（component:component:manage 收敛）+ mode=n 校验，源码文本钉死。
const policySrc = readFileSync(new URL('../src/views/component/tabs/ApprovalPoliciesTab.vue', import.meta.url), 'utf8')
const detailSrc = readFileSync(new URL('../src/views/ComponentDetailView.vue', import.meta.url), 'utf8')
check('审批策略 Tab 注册并按 component:component:manage 收敛', () => {
  assert.match(detailSrc, /path: 'approval-policies', label: '审批策略', action: 'component:component:manage'/)
})
check('ApprovalPoliciesTab 走 approvalApi.upsertPolicy 且 mode=n 校验 minApprovals', () => {
  assert.match(policySrc, /approvalApi\.upsertPolicy\(props\.componentId,/)
  assert.match(policySrc, /mode === 'n' && form\.minApprovals < 1/)
})
check('ApprovalPoliciesTab 编辑已有档位禁改生效范围（upsert 按 scope 匹配）', () => {
  assert.match(policySrc, /:disabled="!!editing\?\.environmentId"/)
})

// 内置角色编辑入口契约：平台角色 isSystem 项编辑链接置灰 + openEditRole 守卫。
// hub 侧 Update 已拦截 cur.IsSystem，前端再置灰避免下发注定 403 的请求。
check('isBuiltinRole 只认 isSystem=true', () => {
  assert.equal(isBuiltinRole({ isSystem: true }), true)
  assert.equal(isBuiltinRole({ isSystem: false }), false)
  assert.equal(isBuiltinRole({}), false)
})
check('AdminRolesView 平台角色内置项编辑置灰且 openEditRole 守卫', () => {
  const src = readFileSync(new URL('../src/views/admin/AdminRolesView.vue', import.meta.url), 'utf8')
  assert.match(src, /<a v-if="!isBuiltinRole\(r\)" @click="openEditRole\(r\)">编辑<\/a>/)
  assert.match(src, /<span v-else class="link-disabled" title="内置角色由系统管理，不可编辑">编辑<\/span>/)
  assert.match(src, /function openEditRole\(r: PlatformRole\) \{\s*if \(isBuiltinRole\(r\)\) return/)
})

// 产品 UI 不承载设计文档引用：讲后端机制/规范编号/架构术语的文案不得出现在
// 任何会渲染的位置——模板文本、label/placeholder、以及数据驱动的 desc/sub/toast。
// 这些文字对使用者完成操作无价值，设计说明归原型 notebar（默认隐藏）。
const uiFiles = [
  '../src/views/AdminDashboardView.vue',
  '../src/views/ClusterPermissionsView.vue',
  '../src/views/CredentialsView.vue',
  '../src/views/OrgDashboardView.vue',
  '../src/views/PipelineEditorView.vue',
  '../src/views/admin/AdminBindingsView.vue',
  '../src/views/admin/AdminRolesView.vue',
  '../src/views/admin/AdminAuthView.vue',
  '../src/views/admin/AdminTargetsView.vue',
  '../src/views/admin/AdminDirectoryView.vue',
  '../src/views/admin/AdminObjectStorageSettings.vue',
  '../src/views/admin/AdminPermissionApprovalsView.vue',
  '../src/views/admin/AdminSettingsView.vue',
  '../src/views/admin/section.ts',
  '../src/views/component/tabs/ApprovalPoliciesTab.vue',
  '../src/views/component/tabs/AuditTab.vue',
  '../src/views/component/tabs/PermissionsTab.vue',
  '../src/views/component/tabs/VarsTab.vue',
  '../src/utils/permission.ts',
]
// 讲系统内部实现/规范编号/架构术语的文案碎片（对使用者无操作价值，归原型/设计文档）。
const designRefMarks = [
  '规范 §2.2', 'ACCOUNT-PERMISSION-MODEL §5', 'hub 不重解释', 'hub 无 client-go',
  'ADR-0002', 'O-39 sweep', 'ACCESS-CONTROL §', 'ui-12 §', '附 D.4',
  '平台级管理面', 'org_admin', 'hub 侧已落地', 'console 消费端', 'K8s RBAC 授权层',
  'hub 落库前 AES-GCM', '协议层登录入口', '身份存储层恒为', '用户目录不迁移',
  '用于登录回调与 KC', '候选来自用户目录', '候选来自组目录', 'realm groups mapper',
  'chart 引导配置', 'permission_requests', 'pipeline_approvals', '自动写绑定',
  '由 hub 判定', 'hub 侧同时强校验', '返回 409', '候选来自 Keycloak',
  '组值取自 token', 'full.path', 'AES-GCM 信封加密', 'hub 永不回明文',
  'hub 已写入', 'hub 审计中间件', 'realmsettings', 'ClusterBinding）',
  '平台级管理面（L1', '（L2：', 'hub sub / 组路径', '用户 sub', '用户详情里的 sub',
  '与 hub 侧 vocabulary', 'hub 未提供删除端点', 'hub 未配置对外地址',
  '整 DAG 一次提交', '阶段 / 任务经级联端点落库', /(?<!:)ops:manage/, 'B4 平台',
  '请填写用户 sub', "Keycloak 的 `sub`", 'Keycloak 用户详情',
]
check('页面渲染文案无设计引用/后端机制说明（含desc/sub/placeholder/toast）', () => {
  for (const rel of uiFiles) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8')
    // 剥离所有注释行（//、/*、*、<!--），只留可能渲染的源码文本。
    const rendered = src.split('\n')
      .filter((l) => {
        const t = l.trim()
        return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*') && !t.startsWith('<!--')
      })
      .join('\n')
    for (const mark of designRefMarks) {
      const hit = mark instanceof RegExp ? mark.test(rendered) : rendered.includes(mark)
      assert.ok(!hit, `${rel} 仍含设计引用: ${mark}`)
    }
  }
})

// ===========================================================================
// groupVocabulary：平台角色表单的候选集从 hub 词汇表派生（console#6 根治）。
// 守护两点：① 分组按 scope、组内保持 hub 字母序；② 本地标签表缺项**不**导致动作
// 不可见——hub 新增动作时表单必须自动出现它，这正是手写副本失效的根因。
check('groupVocabulary 按 scope 分组、组内保持 hub 序', () => {
  const groups = groupVocabulary([
    { action: 'pipeline:pipeline:trigger', scope: 'pipeline:pipeline' },
    { action: 'pipeline:pipeline:read', scope: 'pipeline:pipeline' },
    { action: 'component:component:read', scope: 'component:component' },
  ])
  assert.deepEqual(groups.map((g) => g.label), ['流水线', '组件'])
  assert.deepEqual(groups[0].actions.map((a) => a.value), ['pipeline:pipeline:trigger', 'pipeline:pipeline:read'])
})

check('groupVocabulary：词汇表里有、标签表没有的动作仍可选（不带说明）', () => {
  const groups = groupVocabulary([{ action: 'brandnew:thing:do', scope: 'brandnew:thing' }])
  assert.equal(groups.length, 1)
  assert.equal(groups[0].label, 'brandnew:thing', '未知 scope 原值作组名')
  assert.equal(groups[0].actions[0].value, 'brandnew:thing:do')
  assert.equal(groups[0].actions[0].label, '', '未知动作不带说明')
})

check('groupVocabulary：空输入 -> []（词汇表加载失败时表单不崩）', () => {
  assert.deepEqual(groupVocabulary([]), [])
})

// ===========================================================================
const total = cases.length
console.log(`\n平台权限 UI 纯逻辑冒烟：${pass}/${total} 通过`)
cases.forEach((c) => console.log(c))
if (pass !== total) {
  console.error('\n存在失败用例')
  process.exit(1)
}
console.log('')
