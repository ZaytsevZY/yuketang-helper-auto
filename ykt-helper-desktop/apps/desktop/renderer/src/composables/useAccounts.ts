import { onMounted, onUnmounted, ref } from 'vue';
import type { AccountAction, AccountState } from '@ykt/contracts';

export function useAccounts() {
  const state = ref<AccountState>();
  const error = ref('');
  const busy = ref(false);
  let unsubscribe: (() => void) | undefined;

  async function manage(action: AccountAction) {
    if (busy.value || state.value?.restarting) return false;
    error.value = '';
    busy.value = true;
    try {
      state.value = await window.yuketang.manageAccounts(action);
      return true;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '账号操作失败。';
      return false;
    } finally {
      busy.value = false;
    }
  }

  onMounted(() => {
    unsubscribe = window.yuketang.onAccountsChanged?.((next) => {
      state.value = next;
    });
    void manage({ action: 'list' });
  });
  onUnmounted(() => unsubscribe?.());
  return { state, error, busy, manage };
}
