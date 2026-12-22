import { BrowserEnvironment } from '@ykt/contracts';
import { describe, expect, it } from 'vitest';
import { YuketangActiveClient } from './client.js';

describe('server submission errors', () => {
  it('preserves server explanations without leaking credentials or answers', async () => {
    let requests = 0;
    const client = new YuketangActiveClient({
      credentials: {
        load: async () => ({
          cookieHeader: 'session=private',
          bearerToken: 'private-token',
          userId: 'user',
        }),
      },
      transport: {
        request: async () => {
          requests++;
          return {
            status: 200,
            headers: {},
            body: { code: 50004, msg: '拒绝补交 Bearer sensitive-value' },
          };
        },
      },
    });
    const error = await client
      .submit(BrowserEnvironment.Pro, 'lesson', {
        route: 'retry',
        payload: { problems: [{ problemId: 'problem', result: ['D'] }] },
      })
      .catch((cause: unknown) => cause as Error);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('50004');
    expect(message).toContain('/api/v3/lesson/problem/retry; HTTP 200');
    expect(message).toContain('拒绝补交');
    expect(message).not.toContain('sensitive-value');
    expect(message).not.toContain('private');
    expect(message).not.toContain('result');
    expect(requests).toBe(1);
    client.close();
  });
});
