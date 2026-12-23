<script setup lang="ts">
// 全局确认对话框的唯一渲染出口；由 App.vue 显式挂载，与 ToastHost 同一手法。
// 复用 Modal 承担遮罩与居中；Esc 与遮罩点击均视为取消（危险操作宁可多一次点击）。
import { onBeforeUnmount, onMounted } from 'vue'
import Modal from './Modal.vue'
import { confirmState, settleConfirm } from '@/utils/confirm'

function onKey(e: KeyboardEvent) {
  if (confirmState.open && e.key === 'Escape') settleConfirm(false)
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Modal :open="confirmState.open" :title="confirmState.title" :width="440" @close="settleConfirm(false)">
    <p class="confirm-message">{{ confirmState.message }}</p>
    <template #foot>
      <button class="btn btn-pearl" @click="settleConfirm(false)">{{ confirmState.cancelLabel }}</button>
      <button
        class="btn"
        :class="confirmState.danger ? 'btn-danger' : 'btn-primary'"
        data-testid="confirm-ok"
        @click="settleConfirm(true)"
      >
        {{ confirmState.confirmLabel }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.confirm-message {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--ink);
  white-space: pre-line;
}
</style>
