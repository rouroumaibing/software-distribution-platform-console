// 平台管理分区的唯一事实源：路由 props.section、页头标题/副标题、切换条都取这里。
export type AdminSection =
  | 'permissions'
  | 'permission-approvals'
  | 'targets'
  | 'credentials'
  | 'audit'
  | 'settings'
  | 'upgrade-approvals'
  | 'auth'

export interface AdminSectionDef {
  key: AdminSection
  path: string
  label: string
  title: string
  sub: string
}

export const ADMIN_SECTIONS: AdminSectionDef[] = [
  {
    key: 'permissions',
    path: '/admin/permissions',
    label: '用户与平台权限',
    title: '用户与平台权限',
    sub: '平台级管理 · 组件级授权在各组件详情的「权限」Tab · 主体按 Keycloak sub / 组路径标识',
  },
  {
    key: 'permission-approvals',
    path: '/admin/permission-approvals',
    label: '权限审批',
    title: '权限审批',
    sub: 'permission_requests 待审与历史；与运行审批（pipeline_approvals）严格分区',
  },
  {
    key: 'targets',
    path: '/admin/targets',
    label: '接入管理',
    title: '接入管理',
    sub: '接入目标注册、Runner 安装引导与平台运维只读聚合',
  },
  {
    key: 'credentials',
    path: '/admin/credentials',
    label: '凭据管理',
    title: '凭据管理',
    sub: '凭据注册与加密存储：hub 侧 AES-GCM 信封加密，明文不回流 console',
  },
  {
    key: 'audit',
    path: '/admin/audit',
    label: '审计日志',
    title: '平台审计日志',
    sub: 'hub AuditMiddleware 逐条留痕的只读视图',
  },
  {
    key: 'settings',
    path: '/admin/settings',
    label: '平台设置',
    title: '平台设置',
    sub: '平台级特性开关与触发窗口',
  },
  {
    key: 'upgrade-approvals',
    path: '/admin/upgrade-approvals',
    label: '升级审批',
    title: '升级审批',
    sub: 'B4 平台自升级审批流：Runner 升级需平台级 ops:manage 角色审批后才能派发',
  },
  {
    key: 'auth',
    path: '/admin/auth',
    label: '认证设置',
    title: '认证设置',
    sub: '协议层登录模式与身份提供商目录（realmsettings）',
  },
]

export function adminSectionDef(key: AdminSection): AdminSectionDef {
  return ADMIN_SECTIONS.find((s) => s.key === key) ?? ADMIN_SECTIONS[0]
}
