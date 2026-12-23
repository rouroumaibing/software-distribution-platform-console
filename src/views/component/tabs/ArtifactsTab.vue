<script setup lang="ts">
// 制品 Tab：该组件的制品列表（原 ArtifactListView 的组件内逻辑，去级联）。
import { onMounted, ref } from 'vue'
import { artifactApi, type Artifact } from '@/api/artifact'
import { showToast } from '@/utils/toast'
import { apiErrorMessage } from '@/utils/httpError'

const props = defineProps<{ componentId: string }>()

const artifacts = ref<Artifact[]>([])
const loading = ref(true)

onMounted(async () => {
  try {
    const p = await artifactApi.list({ componentId: props.componentId, page: 1, pageSize: 100 })
    artifacts.value = p.items
  } catch (e: any) {
    showToast('加载失败：' + (apiErrorMessage(e)), 'error')
  } finally {
    loading.value = false
  }
})

async function download(a: Artifact) {
  try {
    await artifactApi.download(a.id)
  } catch (e) {
    showToast(`下载失败：${(e as Error).message}`, 'error')
  }
}

async function remove(a: Artifact) {
  if (!confirm(`确认删除制品 ${a.version}？此操作不可恢复。`)) return
  try {
    await artifactApi.remove(a.id)
    showToast('制品已删除', 'info')
    artifacts.value = artifacts.value.filter((x) => x.id !== a.id)
  } catch (e: any) {
    showToast('删除失败：' + (apiErrorMessage(e)), 'error')
  }
}

function fmtSize(bytes?: number) {
  if (!bytes) return '—'
  if (bytes > 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB'
  if (bytes > 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return bytes + ' B'
}
</script>

<template>
  <div class="card flush">
    <div v-if="loading" class="loading">加载中…</div>
    <div v-else-if="artifacts.length === 0" class="empty">该组件下暂无制品</div>
    <table v-else class="table">
      <thead><tr><th>版本</th><th>类型</th><th>大小</th><th>Commit</th><th>创建时间</th><th></th></tr></thead>
      <tbody>
        <tr v-for="a in artifacts" :key="a.id">
          <td class="mono"><b>{{ a.version }}</b></td>
          <td><span class="chip">{{ a.artifactType }}</span></td>
          <td>{{ fmtSize(a.sizeBytes) }}</td>
          <td class="mono">{{ a.commitSha?.slice(0, 7) || '—' }}</td>
          <td class="mono">{{ new Date(a.createdAt).toLocaleString('zh-CN', { hour12: false }) }}</td>
          <td style="white-space: nowrap">
            <a href="#" @click.prevent="download(a)">下载</a> ·
            <a href="#" style="color: var(--failed-fg)" @click.prevent="remove(a)">删除</a>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
