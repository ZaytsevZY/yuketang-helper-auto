import { ErrorCode, YuketangError } from './errors.js';

export const DefaultAccountId = 'default';

export interface LocalAccount {
  readonly id: string;
  readonly name: string;
}

export interface AccountState {
  readonly activeId: string;
  readonly accounts: readonly LocalAccount[];
  readonly restarting: boolean;
}

export type AccountAction =
  | { action: 'list' }
  | { action: 'add'; name: string }
  | { action: 'rename'; id: string; name: string }
  | { action: 'switch'; id: string }
  | { action: 'remove'; id: string; commit: true };

export function normalizeAccountName(value: unknown): string {
  if (typeof value !== 'string' || /\p{Cc}/u.test(value))
    throw new YuketangError({
      code: ErrorCode.InvalidArgument,
      message: '账号名称无效。',
    });
  const name = value.trim().normalize();
  if (!name || name.length > 32)
    throw new YuketangError({
      code: ErrorCode.InvalidArgument,
      message: '账号名称应为 1 至 32 个字符。',
    });
  return name;
}
