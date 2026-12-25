<script setup lang="ts">
// 平台级对象存储对接。制品默认使用文件系统后端（PVC，部署即有存储）；
// 本页面把存储切换到**客户自备**的 S3 兼容对象存储（产品不分发任何
// 对象存储）。连接元数据存平台设置，AK/SK 由 hub 加密保存且读接口永不回显。
import { onMounted, reactive, ref } from 'vue'
import {
  platformApi,
  type ObjectStorageConfig,
  type ObjectStorageView,
} from '@/api/platform'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'

const PRESETS = [
  { value: 'minio', label: '自有 MinIO', endpoint: '', bucket: '', region: '', secure: true, autoCreateBucket: true },
  { value: 'obs', label: '华为云 OBS', endpoint: 'obs.cn-north-4.myhuaweicloud.com', bucket: '', region: 'cn-north-4', secure: true, autoCreateBucket: false },
  { value: 'oss', label: '阿里云 OSS', endpoint: 'oss-cn-hangzhou.aliyuncs.com', bucket: '', region: 'cn-hangzhou', secure: true, autoCreateBucket: false },
  { value: 'cos', label: '腾讯云 COS', endpoint: 'cos.ap-guangzhou.myqcloud.com', bucket: '', region: 'ap-guangzhou', secure: true, autoCreateBucket: false },
  { value: 's3', label: '自定义 S3 兼容存储', endpoint: '', bucket: '', region: '', secure: true, autoCreateBucket: false },
] as const

const form = reactive<ObjectStorageConfig>({
  profile: 's3',
  driver: 's3',
  endpoint: '',
  bucket: '',
  region: '',
  secure: true,
  autoCreateBucket: false,
  accessKey: '',
  secretKey: '',
  sessionToken: '',
})
const credentialsSet = ref(false)
const revision = ref('')
const saving = ref(false)
const testing = ref(false)

function applyPreset(value: string) {
  const p = PRESETS.find((x) => x.value === value)
  if (!p) return
  form.profile = p.value
  form.endpoint = p.endpoint
  form.bucket = p.bucket
  form.region = p.region
  form.secure = p.secure
  form.autoCreateBucket = p.autoCreateBucket
}

async function load() {
  try {
    const view = (await platformApi.getObjectStorage()) as ObjectStorageView | null
    if (!view) return
    Object.assign(form, {
      profile: view.profile || 's3',
      driver: 's3',
      endpoint: view.endpoint || '',
      bucket: view.bucket || '',
      region: view.region || '',
      secure: Boolean(view.secure),
      autoCreateBucket: Boolean(view.autoCreateBucket),
      accessKey: '',
      secretKey: '',
      sessionToken: '',
    })
    credentialsSet.value = Boolean(view.credentialsSet)
    revision.value = view.revision || ''
  } catch {
    // 读取失败时保留空白表单（存储由客户提供，无内置默认端点）
  }
}

function payload(): ObjectStorageConfig {
  return {
    profile: form.profile,
    driver: 's3',
    endpoint: form.endpoint.trim(),
    bucket: form.bucket.trim(),
    region: form.region?.trim() || '',
    secure: form.secure,
    autoCreateBucket: form.autoCreateBucket,
    accessKey: form.accessKey || undefined,
    secretKey: form.secretKey || undefined,
    sessionToken: form.sessionToken || undefined,
  }
}

async function testConnection() {
  testing.value = true
  try {
    await platformApi.testObjectStorage(payload())
    showToast('连接校验通过', 'info')
  } catch (e) {
    showToast(`连接校验失败：${apiErrorMessage(e)}`, 'error')
  } finally {
    testing.value = false
  }
}

async function save() {
  saving.value = true
  try {
    const view = (await platformApi.saveObjectStorage(payload())) as ObjectStorageView
    credentialsSet.value = Boolean(view.credentialsSet)
    revision.value = view.revision || ''
    form.accessKey = ''
    form.secretKey = ''
    form.sessionToken = ''
    showToast('对象存储配置已保存并生效', 'info')
  } catch (e) {
    showToast(`保存失败：${apiErrorMessage(e)}`, 'error')
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="card" style="max-width: 760px">
    <h2 class="h2" style="margin: 0 0 10px">对象存储对接</h2>
    <p class="muted" style="margin-top: 0">
      制品默认存放在部署时挂载的文件系统（PVC）中，开箱即用，无需本页配置。
      本页面把制品存储切换到<strong>客户自备</strong>的 S3 兼容对象存储（平台不分发任何对象存储产品）；
      AK/SK 加密保存在服务端，读取配置时不回显。
    </p>

    <div class="field" style="margin-bottom: 12px">
      <label>存储类型</label>
      <select v-model="form.profile" class="input" @change="applyPreset(form.profile)">
        <option v-for="p in PRESETS" :key="p.value" :value="p.value">{{ p.label }}</option>
      </select>
    </div>

    <div style="display: flex; gap: 12px; margin-bottom: 12px">
      <div class="field" style="flex: 2">
        <label>Endpoint（host[:port] 或云厂商域名，不带协议）</label>
        <input v-model="form.endpoint" class="input" placeholder="obs.cn-north-4.myhuaweicloud.com" />
      </div>
      <div class="field" style="flex: 1">
        <label>Bucket</label>
        <input v-model="form.bucket" class="input" placeholder="sdp-artifacts" />
      </div>
    </div>

    <div style="display: flex; gap: 12px; margin-bottom: 12px">
      <div class="field" style="flex: 1">
        <label>Region</label>
        <input v-model="form.region" class="input" placeholder="us-east-1" />
      </div>
      <div class="field" style="flex: 1">
        <label class="chk" style="margin-top: 22px">
          <input v-model="form.secure" type="checkbox" />
          使用 HTTPS
        </label>
      </div>
      <div class="field" style="flex: 1">
        <label class="chk" style="margin-top: 22px">
          <input v-model="form.autoCreateBucket" type="checkbox" />
          不存在时自动建桶
        </label>
      </div>
    </div>

    <div style="display: flex; gap: 12px; margin-bottom: 12px">
      <div class="field" style="flex: 1">
        <label>Access Key {{ credentialsSet ? '（已配置，留空保持不变）' : '' }}</label>
        <input v-model="form.accessKey" class="input" type="password" autocomplete="off" />
      </div>
      <div class="field" style="flex: 1">
        <label>Secret Key {{ credentialsSet ? '（已配置，留空保持不变）' : '' }}</label>
        <input v-model="form.secretKey" class="input" type="password" autocomplete="off" />
      </div>
    </div>

    <div class="field" style="margin-bottom: 12px">
      <label>Session Token（可选）</label>
      <input v-model="form.sessionToken" class="input" type="password" autocomplete="off" />
    </div>

    <p class="muted" style="margin: 0 0 14px">
      切换只影响之后产生的制品；已登记制品仍在原存储位置中，切换前请自行迁移历史对象。
      {{ revision ? `当前配置版本：${revision}` : '当前使用文件系统后端。' }}
    </p>

    <div style="display: flex; gap: 10px">
      <button class="btn" :disabled="testing" @click="testConnection">
        {{ testing ? '校验中…' : '测试连接' }}
      </button>
      <button class="btn btn-primary" :disabled="saving" @click="save">
        {{ saving ? '保存中…' : '保存并生效' }}
      </button>
    </div>
  </div>
</template>
