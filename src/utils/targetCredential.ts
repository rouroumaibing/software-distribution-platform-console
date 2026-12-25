// 目标登记的凭据校验与构造（console#29）。
//
// 抽成纯函数的原因：登记表单按 accessMode 分两个凭据分支（kubeconfig / ssh），
// 原先校验条件按 envType 写、提交却按 accessMode 分，主机分支的校验被整段跳过。
// 分支正确性必须在没有浏览器的情况下能被钉死，所以判定逻辑不留在 .vue 里。
import type { CredentialInput, CredentialType } from './credential'
import type { TargetAccessMode } from '../api/target'

export type SshAuthType = Extract<CredentialType, 'ssh-key' | 'ssh-password'>

/** 表单里与凭据相关的字段子集；视图层把 reactive 对象切片传入。 */
export interface TargetCredentialForm {
  accessMode: TargetAccessMode
  /** 已选的已有凭据 id；非空 = 复用，不再新建。 */
  credentialId: string
  /** 粘贴的 kubeconfig 全文（accessMode=kubeconfig 时有效）。 */
  kubeconfig: string
  /** SSH 凭据形态（accessMode=ssh 时有效）。 */
  sshAuthType: SshAuthType
  /** SSH 私钥全文或密码（accessMode=ssh 时有效）。 */
  sshValue: string
}

/** 校验失败时返回给用户看的文案；通过返回 null。按 accessMode 判，不按 envType。 */
export function validateTargetCredential(f: TargetCredentialForm): string | null {
  if (f.credentialId) return null
  if (f.accessMode === 'kubeconfig') {
    return f.kubeconfig.trim() ? null : '请粘贴 kubeconfig 或选择一个已有凭据'
  }
  return f.sshValue.trim() ? null : '请填写 SSH 私钥或密码，或选择一个已有凭据'
}

/**
 * 构造登记时要新建的凭据。调用前必须先过 validateTargetCredential。
 * type 与 accessMode 对应（kubeconfig↔kubeconfig，ssh↔sshAuthType）——hub 侧
 * validateCredentialType 会拒绝错配，前端在这里保证不会发出错配的请求。
 * 复用已有凭据（credentialId 非空）时返回 null，调用方直接用 credentialId。
 */
export function buildTargetCredential(targetName: string, f: TargetCredentialForm): CredentialInput | null {
  if (f.credentialId) return null
  const name = targetName.trim()
  if (f.accessMode === 'ssh') {
    return { name: `${name}-ssh`, type: f.sshAuthType, value: f.sshValue }
  }
  return { name: `${name}-kubeconfig`, type: 'kubeconfig', value: f.kubeconfig }
}

/** 某个 accessMode 允许复用的已有凭据类型，与 hub 侧允许集合一致。 */
export const CREDENTIAL_TYPES_FOR_ACCESS_MODE: Record<TargetAccessMode, CredentialType[]> = {
  kubeconfig: ['kubeconfig'],
  ssh: ['ssh-key', 'ssh-password'],
}
