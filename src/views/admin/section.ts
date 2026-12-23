// 平台管理各域的唯一事实源：页头标题/副标题、左栏菜单项、全局搜索直达项、
// 平台管理台入口卡片都从这里派生。改一个页面名字只改这一处。
// 管理域之间不在页内切换（切换由左栏承担，见 AdminPageHeader）。
export type AdminSection =
  | 'permissions'
  | 'permission-approvals'
  | 'targets'
  | 'credentials'
  | 'cluster-permissions'
  | 'audit'
  | 'settings'
  | 'auth'

export interface AdminSectionDef {
  key: AdminSection
  path: string
  /** 页面名：菜单、搜索、页头、入口卡片共用同一文案。 */
  title: string
  /** 页头副标题：一句话说明该域管什么。 */
  sub: string
  /** 左栏图标名（MainLayout 的 svg 表键）。 */
  icon: 'shield' | 'check' | 'cloud' | 'lock' | 'server' | 'list' | 'gear' | 'key'
}

export const ADMIN_SECTIONS: AdminSectionDef[] = [
  {
    key: 'permissions',
    path: '/admin/permissions',
    title: '用户与权限',
    sub: '平台级管理；组件级授权在各组件详情的「权限」Tab',
    icon: 'shield',
  },
  {
    key: 'permission-approvals',
    path: '/admin/permission-approvals',
    title: '权限审批',
    sub: '权限申请待审与历史；与运行审批分开管理',
    icon: 'check',
  },
  {
    key: 'targets',
    path: '/admin/targets',
    title: '接入管理',
    sub: '接入目标注册、连接测试与平台运维只读聚合',
    icon: 'cloud',
  },
  {
    key: 'credentials',
    path: '/admin/credentials',
    title: '凭据管理',
    sub: '凭据注册与加密存储，明文不回显',
    icon: 'lock',
  },
  {
    key: 'cluster-permissions',
    path: '/admin/cluster-permissions',
    title: '集群权限',
    sub: '集群角色绑定与 kubeconfig 管理',
    icon: 'server',
  },
  {
    key: 'audit',
    path: '/admin/audit',
    title: '审计日志',
    sub: '操作逐条留痕的只读视图',
    icon: 'list',
  },
  {
    key: 'settings',
    path: '/admin/settings',
    title: '平台设置',
    sub: '平台级特性开关与触发窗口',
    icon: 'gear',
  },
  {
    key: 'auth',
    path: '/admin/auth',
    title: '认证设置',
    sub: '登录模式与身份提供商',
    icon: 'key',
  },
]

export function adminSectionDef(key: AdminSection): AdminSectionDef {
  return ADMIN_SECTIONS.find((s) => s.key === key) ?? ADMIN_SECTIONS[0]
}
