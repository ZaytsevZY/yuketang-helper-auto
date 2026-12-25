<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { DefaultAccountId, type LocalAccount } from '@ykt/contracts';
import { useAccounts } from '../composables/useAccounts';

const { state, error, busy, manage } = useAccounts();
const name = ref('');
const editingId = ref('');
const pending = ref<{ action: 'remove' | 'switch'; account: LocalAccount }>();
const locked = computed(() => busy.value || state.value?.restarting);

function reset() {
  name.value = '';
  editingId.value = '';
  pending.value = undefined;
  error.value = '';
}

watch(state, (next) => {
  // A CLI change can invalidate an open confirmation or rename.
  if (next && !busy.value) reset();
});

async function saveName() {
  const ok = await manage(
    editingId.value
      ? { action: 'rename', id: editingId.value, name: name.value }
      : { action: 'add', name: name.value },
  );
  if (ok) reset();
}

async function confirm() {
  if (!pending.value) return;
  const { action, account } = pending.value;
  const ok = await manage(
    action === 'remove'
      ? { action, id: account.id, commit: true }
      : { action, id: account.id },
  );
  if (ok) reset();
}
</script>

<template>
  <fieldset class="accounts" :disabled="locked">
    <legend>账号管理</legend>
    <p>
      各账号的登录状态、课程、缓存和 AI
      配置独立保存。首次切换后请在雨课堂网页登录。
    </p>
    <ul>
      <li v-for="account in state?.accounts" :key="account.id">
        <span class="name" :title="account.name">{{ account.name }}</span>
        <strong v-if="account.id === state?.activeId">当前</strong>
        <button
          v-else
          type="button"
          @click="pending = { action: 'switch', account }"
        >
          切换
        </button>
        <button
          type="button"
          @click="
            reset();
            editingId = account.id;
            name = account.name;
          "
        >
          改名
        </button>
        <button
          v-if="
            account.id !== DefaultAccountId && account.id !== state?.activeId
          "
          type="button"
          class="danger"
          @click="pending = { action: 'remove', account }"
        >
          移除
        </button>
      </li>
    </ul>
    <p v-if="state?.restarting" role="status">正在重启并切换账号…</p>
    <div v-else-if="pending" class="confirm">
      <p v-if="pending.action === 'switch'">
        切换到「{{
          pending.account.name
        }}」会重启桌面端、关闭所有标签页并断开课堂连接。请先保存未完成的内容。
      </p>
      <p v-else>
        移除「{{
          pending.account.name
        }}」并将该账号的本地数据移到回收站？雨课堂网站上的账号会保留。
      </p>
      <button
        type="button"
        :class="pending.action === 'remove' ? 'danger' : 'primary'"
        @click="confirm"
      >
        {{ pending.action === 'remove' ? '确认移除' : '重启并切换' }}
      </button>
      <button type="button" @click="reset">取消</button>
    </div>
    <form v-else @submit.prevent="saveName">
      <input
        v-model="name"
        maxlength="32"
        placeholder="本地账号名称"
        aria-label="本地账号名称"
        required
      />
      <button class="primary" type="submit" :disabled="!name.trim()">
        {{ editingId ? '保存名称' : '添加账号' }}
      </button>
      <button v-if="editingId" type="button" @click="reset">取消</button>
    </form>
    <p v-if="error" class="danger" role="alert">{{ error }}</p>
  </fieldset>
</template>

<style scoped>
.accounts {
  min-inline-size: 0;
  margin: 0 0 14px;
  padding: 8px 11px 12px;
  border: 1px solid var(--line);
  border-radius: 7px;
  font-size: 13px;
}
legend {
  padding: 0 5px;
  font-weight: 750;
}
p {
  margin: 0;
  line-height: 1.55;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
ul {
  list-style: none;
  margin: 8px 0;
  padding: 0;
}
li,
form,
.confirm {
  display: flex;
  gap: 6px;
  align-items: center;
}
li {
  padding: 5px 0;
  border-bottom: 1px solid var(--line);
}
.name,
input {
  min-width: 0;
  flex: 1;
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
button,
input {
  border: 1px solid var(--line-strong);
  background: var(--surface);
  padding: 5px 8px;
  border-radius: 5px;
  font-size: inherit;
}
button:hover {
  background: var(--surface-subtle);
}
strong {
  color: var(--green);
}
button.primary {
  background: var(--green);
  color: white;
  border-color: var(--green);
}
button.primary:hover {
  background: var(--green-strong);
}
.danger {
  color: #a73024;
}
.confirm {
  flex-wrap: wrap;
}
.confirm p {
  flex-basis: 100%;
}
</style>
