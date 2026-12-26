<script setup lang="ts">
// §5.1 变更窗口（平台级特性开关）：开启后仅窗口内可触发新运行。
import { onMounted, reactive, ref } from 'vue'
import { platformApi, type ChangeWindow } from '@/api/platform'
import { showToast } from '@/utils/toast'
import AdminExecCapacitySettings from './AdminExecCapacitySettings.vue'
import AdminObjectStorageSettings from './AdminObjectStorageSettings.vue'

const WEEKDAY_OPTS = [
  { value: 1, label: '一' }, { value: 2, label: '二' }, { value: 3, label: '三' },
  { value: 4, label: '四' }, { value: 5, label: '五' }, { value: 6, label: '六' },
  { value: 0, label: '日' },
] as const
const changeWindow = reactive<ChangeWindow>({ enabled: false, start: '09:00', end: '18:00', weekdays: [] })
const cwSaving = ref(false)

async function loadChangeWindow() {
  try {
    const cw = await platformApi.getChangeWindow()
    changeWindow.enabled = cw.enabled
    changeWindow.start = cw.start || '09:00'
    changeWindow.end = cw.end || '18:00'
    changeWindow.weekdays = cw.weekdays ?? []
  } catch {
    // 端点缺失时保留默认关闭档
  }
}

async function saveChangeWindow() {
  cwSaving.value = true
  try {
    const saved = await platformApi.updateChangeWindow({
      enabled: changeWindow.enabled,
      start: changeWindow.start,
      end: changeWindow.end,
      weekdays: changeWindow.weekdays ?? [],
    })
    Object.assign(changeWindow, saved, { weekdays: saved.weekdays ?? [] })
    showToast('变更窗口已保存', 'info')
  } finally {
    cwSaving.value = false
  }
}

onMounted(() => {
  loadChangeWindow()
})
</script>

<template>
  <!-- 前端在触发弹窗预拦截，hub 在 Trigger 入口强校验（409 同形状）。 -->
  <div class="card" style="max-width: 640px">
    <h2 class="h2" style="margin: 0 0 10px">变更窗口</h2>
    <p class="muted" style="margin-top: 0">
      开启后，<strong>只有窗口内的时段允许触发新运行</strong>（所有来源：手动 / 定时 / Webhook / 事件）。
      窗口外的触发会被拒绝。
    </p>
    <div class="field" style="margin-bottom: 12px">
      <label class="chk">
        <input v-model="changeWindow.enabled" type="checkbox" />
        启用变更窗口管控
      </label>
    </div>
    <div style="display: flex; gap: 12px; margin-bottom: 12px">
      <div class="field">
        <label>每日开始</label>
        <input v-model="changeWindow.start" class="input" type="time" />
      </div>
      <div class="field">
        <label>每日结束</label>
        <input v-model="changeWindow.end" class="input" type="time" />
      </div>
    </div>
    <div class="field" style="margin-bottom: 14px">
      <label>允许星期（不选 = 每天）</label>
      <div style="display: flex; gap: 6px; flex-wrap: wrap">
        <label v-for="d in WEEKDAY_OPTS" :key="d.value" class="chk">
          <input v-model="changeWindow.weekdays" type="checkbox" :value="d.value" />
          {{ d.label }}
        </label>
      </div>
    </div>
    <button class="btn btn-primary" :disabled="cwSaving" @click="saveChangeWindow">
      {{ cwSaving ? '保存中…' : '保存变更窗口' }}
    </button>
  </div>

  <AdminExecCapacitySettings style="margin-top: 20px" />

  <AdminObjectStorageSettings style="margin-top: 20px" />
</template>
