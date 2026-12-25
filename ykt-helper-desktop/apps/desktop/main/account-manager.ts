import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import {
  DefaultAccountId,
  normalizeAccountName,
  ErrorCode,
  YuketangError,
  type AccountState,
  type LocalAccount,
} from '@ykt/contracts';

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function invalid(message: string): never {
  throw new YuketangError({ code: ErrorCode.InvalidArgument, message });
}

function readAccounts(path: string): LocalAccount[] {
  if (!existsSync(path)) return [{ id: DefaultAccountId, name: '默认账号' }];
  const rows: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const ids = new Set<string>();
  const names = new Set<string>();
  if (!Array.isArray(rows)) invalid('账号列表损坏。');
  const accounts = rows.map((row: unknown) => {
    if (!row || typeof row !== 'object' || !('id' in row) || !('name' in row))
      invalid('账号列表损坏。');
    const { id } = row;
    const name = normalizeAccountName(row.name);
    if (
      typeof id !== 'string' ||
      (id !== DefaultAccountId && !uuid.test(id)) ||
      ids.has(id) ||
      names.has(name)
    )
      invalid('账号列表损坏。');
    ids.add(id);
    names.add(name);
    return { id, name };
  });
  if (!ids.has(DefaultAccountId)) invalid('账号列表缺少默认账号。');
  return accounts;
}

function ensureDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) invalid('账号数据目录无效。');
}

// The first entry is the next startup profile. Keep the running process
// pinned to its original directory until Electron has completely exited.
export class AccountManager {
  private readonly file: string;
  private accounts: LocalAccount[];
  private readonly runningId: string;
  readonly directory: string;
  private removing = false;

  constructor(
    private readonly root: string,
    private readonly trash: (path: string) => Promise<void>,
  ) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.file = join(root, 'accounts.json');
    this.accounts = readAccounts(this.file);
    this.runningId = this.accounts[0]!.id;
    this.directory = this.profile(this.runningId);
  }

  private profile(id: string): string {
    if (id === DefaultAccountId) return this.root;
    const parent = join(this.root, 'accounts');
    ensureDirectory(parent);
    const path = join(parent, id);
    ensureDirectory(path);
    return path;
  }

  get state(): AccountState {
    const activeId = this.accounts[0]!.id;
    return {
      activeId,
      accounts: this.accounts,
      restarting: activeId !== this.runningId,
    };
  }

  private save(accounts: LocalAccount[]): AccountState {
    const temp = this.file + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify(accounts), { mode: 0o600, flag: 'wx' });
    renameSync(temp, this.file);
    this.accounts = accounts;
    return this.state;
  }

  async manage(input: unknown, answerPending = false): Promise<AccountState> {
    if (!input || typeof input !== 'object' || !('action' in input))
      invalid('账号操作无效。');
    const { action } = input;
    if (action === 'list') return this.state;
    if (this.removing || this.state.restarting)
      invalid('正在处理账号，请稍后再试。');
    const id = 'id' in input ? input.id : undefined;
    const account = this.accounts.find((item) => item.id === id);
    if (action === 'add' || action === 'rename') {
      const name = normalizeAccountName(
        'name' in input ? input.name : undefined,
      );
      if (
        this.accounts.some(
          (item) =>
            item.name === name && (action === 'add' || item !== account),
        )
      )
        invalid('账号名称已存在。');
      if (action === 'add')
        return this.save([...this.accounts, { id: randomUUID(), name }]);
      if (!account) invalid('找不到该账号。');
      return this.save(
        this.accounts.map((item) =>
          item === account ? { ...item, name } : item,
        ),
      );
    }
    if (!account) invalid('找不到该账号。');
    const others = this.accounts.filter((item) => item !== account);
    if (action === 'switch') {
      if (account.id === this.runningId) return this.state;
      if (answerPending) invalid('请先关闭当前作答窗口。');
      this.profile(account.id);
      return this.save([account, ...others]);
    }
    if (action === 'remove') {
      if (account.id === this.runningId || account.id === DefaultAccountId)
        invalid('不能移除当前账号或默认账号。');
      if (!('commit' in input) || input.commit !== true)
        invalid('移除账号需要明确确认。');
      this.removing = true;
      try {
        // New entries have no profile until first use.
        if (existsSync(join(this.root, 'accounts', account.id))) {
          await this.trash(this.profile(account.id));
        }
        return this.save(others);
      } finally {
        this.removing = false;
      }
    }
    invalid('账号操作无效。');
  }
}
