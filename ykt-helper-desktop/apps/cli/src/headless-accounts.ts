import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { AssignmentReadError, parseAssignmentSession } from '@ykt/backend';
import { normalizeAccountName, type AccountAction } from '@ykt/contracts';

const directory = () => join(homedir(), '.yuketang-helper-cli');

function invalid(message: string): never {
  throw new AssignmentReadError('INVALID_ARGUMENT', message);
}

export function resolveSessionFile(
  explicit: string | undefined,
  environment: string | undefined,
  root = directory(),
): string | undefined {
  if (explicit) return explicit;
  const selected = selectedSessionFile(root);
  if (selected && environment && resolve(environment) !== selected) {
    invalid(
      'YKT_SESSION_FILE 与已选账号不一致，请显式指定 --session-file 或取消该环境变量。',
    );
  }
  return selected ?? environment;
}

export function selectedSessionFile(root = directory()): string | undefined {
  const path = join(root, 'accounts.sqlite');
  if (!existsSync(path)) return undefined;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('SELECT file FROM accounts WHERE selected = 1').get()
      ?.file as string | undefined;
  } finally {
    db.close();
  }
}

// Store references only. Session contents stay in the user-supplied files.
export function manageHeadlessAccounts(
  input: AccountAction,
  file?: string,
  root = directory(),
) {
  let path: string | undefined;
  if (input.action === 'add') {
    if (!file || file === '-')
      invalid(
        '添加独立账号需要 --session-file <path> 指向可重复读取的会话文件。',
      );
    path = resolve(file);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      invalid('无法读取有效的 JSON 会话文件。');
    }
    parseAssignmentSession(parsed);
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(root, 'accounts.sqlite'));
  try {
    db.exec(`PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL,
        file TEXT UNIQUE NOT NULL, selected INTEGER NOT NULL DEFAULT 0
      );
      BEGIN IMMEDIATE;`);
    if (input.action === 'add' || input.action === 'rename') {
      const name = normalizeAccountName(input.name);
      if (input.action === 'add') {
        if (
          !db
            .prepare(
              'INSERT OR IGNORE INTO accounts(id, name, file) VALUES (?, ?, ?)',
            )
            .run(randomUUID(), name, path!).changes
        )
          invalid('账号名称或会话文件已存在。');
      } else if (
        !db
          .prepare('UPDATE OR IGNORE accounts SET name = ? WHERE id = ?')
          .run(name, input.id).changes
      )
        invalid('找不到该账号或名称已存在。');
    } else if (input.action === 'switch') {
      if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(input.id))
        invalid('找不到该账号。');
      db.prepare('UPDATE accounts SET selected = (id = ?)').run(input.id);
    } else if (input.action === 'remove') {
      if (input.commit !== true) invalid('移除账号需要明确确认。');
      if (
        !db.prepare('DELETE FROM accounts WHERE id = ?').run(input.id).changes
      )
        invalid('找不到该账号。');
    }
    const accounts = db
      .prepare('SELECT id, name FROM accounts ORDER BY selected DESC, rowid')
      .all();
    const activeId =
      db.prepare('SELECT id FROM accounts WHERE selected = 1').get()?.id ??
      null;
    db.exec('COMMIT');
    return { accounts, activeId, restarting: false };
  } finally {
    db.close();
  }
}
