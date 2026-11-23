// 用户/组目录状态（经 hub 代理 Keycloak Admin REST）在权限域各视图间共享：
// 目录不可用时整块隐藏、授权表单退化为手输 sub / 组路径。
import { ref } from 'vue'
import { directoryApi, type KCGroup, type KCUser } from '@/api/permission'

const dirUsers = ref<KCUser[]>([])
const dirGroups = ref<KCGroup[]>([])
const dirAvailable = ref(false)

export function useAdminDirectory() {
  async function loadDirectory() {
    try {
      const [users, groups] = await Promise.all([directoryApi.users.list(), directoryApi.groups.list()])
      dirUsers.value = users
      dirGroups.value = groups
      dirAvailable.value = true
    } catch {
      // 目录代理 404 / 403：静默退化，手输兜底
    }
  }
  return { dirUsers, dirGroups, dirAvailable, loadDirectory }
}
