// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { AccountAction, AccountState } from '@ykt/contracts';
import AccountManager from '../../apps/desktop/renderer/src/components/AccountManager.vue';

let app: App;
afterEach(() => {
  app.unmount();
  vi.unstubAllGlobals();
});

it('requires confirmation, cancels stale prompts on CLI changes and displays errors', async () => {
  const state: AccountState = {
    activeId: 'default',
    restarting: false,
    accounts: [
      { id: 'default', name: '默认账号' },
      { id: 'other', name: '备用' },
    ],
  };
  const manageAccounts = vi.fn(async (input: AccountAction) => {
    if (input.action === 'add') throw new Error('账号名称已存在。');
    return state;
  });
  let notify!: (state: AccountState) => void;
  vi.stubGlobal('yuketang', {
    manageAccounts,
    onAccountsChanged: (fn: typeof notify) => {
      notify = fn;
      return () => {};
    },
  });
  const host = document.createElement('div');
  app = createApp(AccountManager);
  app.mount(host);
  const button = (text: string) =>
    Array.from(host.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === text,
    );
  await vi.waitFor(() => expect(button('切换')).toBeDefined());
  button('切换')!.click();
  await nextTick();
  expect(host.textContent).toContain('重启桌面端');
  expect(manageAccounts).toHaveBeenCalledTimes(1);
  notify({ ...state });
  await nextTick();
  expect(button('重启并切换')).toBeUndefined();
  button('移除')!.click();
  await nextTick();
  button('确认移除')!.click();
  await vi.waitFor(() => expect(button('确认移除')).toBeUndefined());
  expect(manageAccounts).toHaveBeenLastCalledWith({
    action: 'remove',
    id: 'other',
    commit: true,
  });
  const input = host.querySelector('input')!;
  input.value = '备用';
  input.dispatchEvent(new Event('input'));
  host.querySelector('form')!.dispatchEvent(new Event('submit'));
  await vi.waitFor(() =>
    expect(host.querySelector('[role=alert]')?.textContent).toContain('已存在'),
  );
  button('切换')!.click();
  await nextTick();
  button('重启并切换')!.click();
  expect(manageAccounts).toHaveBeenLastCalledWith({
    action: 'switch',
    id: 'other',
  });
});
