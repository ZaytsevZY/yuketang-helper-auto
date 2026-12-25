import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountManager } from '../../apps/desktop/main/account-manager.js';
import {
  manageHeadlessAccounts,
  selectedSessionFile,
  resolveSessionFile,
} from '../../apps/cli/src/headless-accounts.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ykt-account-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('keeps legacy storage, switches on restart and remembers the most recent accounts', async () => {
  const open = () => new AccountManager(root, async () => {});
  const manager = open();
  expect(manager.directory).toBe(root);
  expect(manager.state.activeId).toBe('default');
  const added = await manager.manage({ action: 'add', name: ' 工作 ' });
  const id = added.accounts[1]!.id;
  expect(added.activeId).toBe('default');
  expect(added.accounts[1]!.name).toBe('工作');
  await manager.manage({ action: 'rename', id, name: '助教' });
  await expect(manager.manage({ action: 'switch', id }, true)).rejects.toThrow(
    '作答窗口',
  );
  expect(open().directory).toBe(root);
  expect(await manager.manage({ action: 'switch', id })).toMatchObject({
    activeId: id,
    restarting: true,
  });
  expect(manager.directory).toBe(root);
  await expect(
    manager.manage({ action: 'switch', id: 'default' }),
  ).rejects.toThrow('稍后');
  const second = open();
  expect(second.directory).toBe(join(root, 'accounts', id));
  expect(second.state.accounts[0]).toEqual({ id, name: '助教' });
  expect((await second.manage({ action: 'switch', id })).restarting).toBe(
    false,
  );
  await second.manage({ action: 'switch', id: 'default' });
  expect(open().directory).toBe(root);
  expect(open().state.accounts[1]?.id).toBe(id);
});

it('rejects malformed actions, duplicate names, invalid ids and unsafe registry paths', async () => {
  const trash = vi.fn(async () => {});
  const manager = new AccountManager(root, trash);
  for (const input of [
    null,
    {},
    { action: 'add', name: ' ' },
    { action: 'add', name: 'a'.repeat(33) },
    { action: 'add', name: '默认账号' },
    { action: 'remove', id: '../../', commit: true },
    { action: 'switch', id: '../../' },
  ]) {
    await expect(manager.manage(input)).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  }
  expect(trash).not.toHaveBeenCalled();
  const registry = join(root, 'accounts.json');
  writeFileSync(
    registry,
    JSON.stringify([{ id: '../escape', name: 'X' }, ...manager.state.accounts]),
  );
  expect(() => new AccountManager(root, trash)).toThrow('损坏');
  expect(readFileSync(registry, 'utf8')).toContain('../escape');
});

it('refuses a linked accounts directory', async () => {
  const manager = new AccountManager(root, async () => {});
  const id = (await manager.manage({ action: 'add', name: '另一个账号' }))
    .accounts[1]!.id;
  symlinkSync(root, join(root, 'accounts'), 'junction');
  await expect(manager.manage({ action: 'switch', id })).rejects.toThrow(
    '目录',
  );
  expect(manager.state.activeId).toBe('default');
});

it('only trashes confirmed inactive profiles and keeps the entry on failure', async () => {
  const trash = vi.fn(async (_path: string) => {});
  const manager = new AccountManager(root, trash);
  const id = (await manager.manage({ action: 'add', name: '助教' }))
    .accounts[1]!.id;
  const remove = { action: 'remove', id, commit: true };
  await expect(manager.manage({ ...remove, commit: 'true' })).rejects.toThrow(
    '确认',
  );
  await manager.manage({ action: 'switch', id });
  const second = new AccountManager(root, trash);
  await expect(second.manage(remove)).rejects.toThrow('不能移除');
  await expect(second.manage({ ...remove, id: 'default' })).rejects.toThrow(
    '不能移除',
  );
  expect(trash).not.toHaveBeenCalled();
  await second.manage({ action: 'switch', id: 'default' });
  const third = new AccountManager(root, trash);
  trash.mockRejectedValueOnce(new Error('busy'));
  await expect(third.manage(remove)).rejects.toThrow('busy');
  expect(third.state.accounts).toHaveLength(2);
  const removing = third.manage(remove);
  await expect(third.manage({ action: 'switch', id })).rejects.toThrow('稍后');
  await removing;
  expect(trash).toHaveBeenCalledWith(join(root, 'accounts', id));
  expect(new AccountManager(root, trash).state.accounts).toHaveLength(1);
});

it('uses separate headless aliases without disclosing or deleting session files', () => {
  const file = join(root, 'one.json');
  const other = join(root, 'two.json');
  const data = JSON.stringify({
    environment: 'pro',
    cookieHeader: 'sessionid=private-test-value',
  });
  writeFileSync(file, data);
  writeFileSync(other, data.replace('value', 'other'));
  const manage = (
    input: Parameters<typeof manageHeadlessAccounts>[0],
    path?: string,
  ) => manageHeadlessAccounts(input, path, root);
  expect(selectedSessionFile(root)).toBeUndefined();
  expect(() => manage({ action: 'add', name: 'A' }, '-')).toThrow(
    'session-file',
  );
  const added = manage({ action: 'add', name: 'A' }, file);
  expect(added.activeId).toBeNull();
  expect(() => manage({ action: 'add', name: 'A' }, other)).toThrow('已存在');
  const second = manage({ action: 'add', name: 'B' }, other);
  const id = String(second.accounts[0]!.id);
  const id2 = String(second.accounts[1]!.id);
  manage({ action: 'switch', id });
  expect(selectedSessionFile(root)).toBe(resolve(file));
  const state = manage({ action: 'rename', id, name: '新的备注' });
  expect(state.accounts[0]).toEqual({ id, name: '新的备注' });
  expect(JSON.stringify(state)).not.toContain(file);
  expect(
    readFileSync(join(root, 'accounts.sqlite')).includes('private-test-value'),
  ).toBe(false);
  expect(() => manage({ action: 'switch', id: 'unknown' })).toThrow('找不到');
  expect(selectedSessionFile(root)).toBe(resolve(file));
  manage({ action: 'switch', id: id2 });
  expect(selectedSessionFile(root)).toBe(resolve(other));
  expect(resolveSessionFile(undefined, undefined, root)).toBe(resolve(other));
  expect(resolveSessionFile('-', file, root)).toBe('-');
  expect(() => resolveSessionFile(undefined, file, root)).toThrow('不一致');
  manage({ action: 'remove', id: id2, commit: true });
  expect(selectedSessionFile(root)).toBeUndefined();
  expect(readFileSync(other, 'utf8')).toContain('private-test-other');
});
