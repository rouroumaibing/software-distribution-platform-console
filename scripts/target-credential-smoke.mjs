// 目标登记凭据分支的纯逻辑单测（console#29）。无浏览器、无外部库，直接 import 源码 .ts。
//
// 钉死的是这个缺陷的形状：校验条件与提交字段不同源，导致主机分支校验被跳过、
// 提交一个空 kubeconfig 凭据到 ssh 目标上。表驱动覆盖两个 accessMode × 新建/复用。
// 跑法：node scripts/target-credential-smoke.mjs；已接入 pnpm test。
import assert from 'node:assert/strict'
import {
  validateTargetCredential,
  buildTargetCredential,
  CREDENTIAL_TYPES_FOR_ACCESS_MODE,
} from '../src/utils/targetCredential.ts'

let passed = 0
let failed = 0
function check(name, fn) {
  try {
    fn()
    passed++
    console.log(`  ✓ ${name}`)
  } catch (e) {
    failed++
    console.error(`  ✗ ${name}\n    ${e.message}`)
  }
}

const base = { accessMode: 'ssh', credentialId: '', kubeconfig: '', sshAuthType: 'ssh-password', sshValue: '' }

console.log('target-credential-smoke')

check('主机 + 空 sshValue：必须被校验拦下（原缺陷：此分支曾被跳过）', () => {
  const err = validateTargetCredential({ ...base, accessMode: 'ssh', sshValue: '   ' })
  assert.match(err ?? '', /SSH/)
})

check('主机 + 有 sshValue：校验通过', () => {
  assert.equal(validateTargetCredential({ ...base, sshValue: 'secret' }), null)
})

check('k8s + 空 kubeconfig：校验拦下', () => {
  const err = validateTargetCredential({ ...base, accessMode: 'kubeconfig', kubeconfig: '' })
  assert.match(err ?? '', /kubeconfig/)
})

check('k8s + 有 kubeconfig：校验通过', () => {
  assert.equal(validateTargetCredential({ ...base, accessMode: 'kubeconfig', kubeconfig: 'apiVersion: v1' }), null)
})

check('复用已有凭据：无论内容是否为空都通过（不再新建）', () => {
  assert.equal(validateTargetCredential({ ...base, credentialId: 'c1', sshValue: '' }), null)
  assert.equal(validateTargetCredential({ ...base, accessMode: 'kubeconfig', credentialId: 'c1', kubeconfig: '' }), null)
})

check('新建 ssh-password 凭据：type 必须是 ssh-password，值来自 sshValue', () => {
  const c = buildTargetCredential('  tx-host ', { ...base, sshAuthType: 'ssh-password', sshValue: 'pw' })
  assert.deepEqual(c, { name: 'tx-host-ssh', type: 'ssh-password', value: 'pw' })
})

check('新建 ssh-key 凭据：type 必须是 ssh-key', () => {
  const c = buildTargetCredential('tx-host', { ...base, sshAuthType: 'ssh-key', sshValue: '-----BEGIN' })
  assert.equal(c.type, 'ssh-key')
  assert.equal(c.value, '-----BEGIN')
})

check('新建 kubeconfig 凭据：type 必须是 kubeconfig', () => {
  const c = buildTargetCredential('tx-k8s', { ...base, accessMode: 'kubeconfig', kubeconfig: 'apiVersion: v1' })
  assert.deepEqual(c, { name: 'tx-k8s-kubeconfig', type: 'kubeconfig', value: 'apiVersion: v1' })
})

check('复用已有凭据：buildTargetCredential 返回 null（调用方直接用 credentialId）', () => {
  assert.equal(buildTargetCredential('x', { ...base, credentialId: 'c1', sshValue: 'pw' }), null)
})

check('允许集合与 hub validateCredentialType 一致：ssh 不含 kubeconfig，kubeconfig 不含 ssh', () => {
  assert.deepEqual(CREDENTIAL_TYPES_FOR_ACCESS_MODE.ssh, ['ssh-key', 'ssh-password'])
  assert.deepEqual(CREDENTIAL_TYPES_FOR_ACCESS_MODE.kubeconfig, ['kubeconfig'])
  assert.ok(!CREDENTIAL_TYPES_FOR_ACCESS_MODE.ssh.includes('kubeconfig'))
  assert.ok(!CREDENTIAL_TYPES_FOR_ACCESS_MODE.kubeconfig.includes('ssh-key'))
})

console.log(`target-credential-smoke: ${passed}/${passed + failed} passed`)
if (failed) process.exit(1)
