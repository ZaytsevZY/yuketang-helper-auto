import { BrowserEnvironment } from '@ykt/contracts';
import { describe, expect, it } from 'vitest';

import { hostAdapterFor, normalizeTimestamp } from './active/host-adapter.js';
import { FetchHttpTransport } from './active/http-transport.js';
import {
  LessonWebSocketManager,
  type LessonSocket,
} from './active/lesson-websocket.js';
import { SessionManager } from './active/session-manager.js';
import { BrowserLessonCollector } from './active/browser-lesson-collector.js';
import { NetworkRecorder } from './recorder.js';

describe('M4 active routing', () => {
  it('uses one fixed adapter per environment and normalizes timestamps', () => {
    expect(hostAdapterFor(BrowserEnvironment.Standard).checkinUrl).toBe(
      'https://www.yuketang.cn/api/v3/lesson/checkin',
    );
    expect(hostAdapterFor(BrowserEnvironment.Pro).webSocketUrl).toBe(
      'wss://pro.yuketang.cn/wsapp/',
    );
    expect(hostAdapterFor(BrowserEnvironment.Changjiang).origin).toBe(
      'https://changjiang.yuketang.cn',
    );
    expect(
      hostAdapterFor(BrowserEnvironment.Standard).answerUrl.endsWith(
        '/api/v3/lesson/problem/answer',
      ),
    ).toBe(true);
    expect(
      hostAdapterFor(BrowserEnvironment.Standard).retryUrl.endsWith(
        '/api/v3/lesson/problem/retry',
      ),
    ).toBe(true);
    expect(
      hostAdapterFor(BrowserEnvironment.Standard).parseLessons({
        result: [{ lesson_id: 8, status: '1' }],
      }),
    ).toMatchObject([{ id: '8', status: 'active' }]);
    expect(
      hostAdapterFor(BrowserEnvironment.Standard).parseUser({
        data: { user_info: { user_id: 42, name: 'Student' } },
      }),
    ).toEqual({ id: '42', name: 'Student' });
    expect(normalizeTimestamp(1_700_000_000)).toBe(1_700_000_000_000);
    expect(normalizeTimestamp(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(
      hostAdapterFor(BrowserEnvironment.Standard).parseCheckin(
        { data: { lessonToken: 'token', expiresIn: 2 } },
        1000,
      ).expiresAt,
    ).toBe(3000);
  });

  it('keeps Huanghe HTTP and WebSocket traffic on its own origin', async () => {
    const adapter = hostAdapterFor('huanghe');
    const origin = 'https://huanghe.yuketang.cn';
    expect(adapter.webSocketUrl).toBe('wss://huanghe.yuketang.cn/wsapp/');
    for (const url of [
      adapter.userUrl,
      adapter.onLessonUrl,
      adapter.checkinUrl,
      adapter.presentationUrl('9'),
      adapter.answerUrl,
      adapter.retryUrl,
    ]) {
      expect(new URL(url).origin).toBe(origin);
    }
    const sessions = new SessionManager({
      load: async (env) => ({
        cookieHeader: 'session=' + env,
        bearerToken: env,
        userId: null,
      }),
    });
    sessions.setLessonToken('changjiang', '7', {
      lessonToken: 'other',
      expiresAt: null,
    });
    const headers = await sessions.headers('huanghe', '7');
    expect(headers).toMatchObject({
      origin,
      referer: origin + '/',
      cookie: 'session=huanghe',
      authorization: 'Bearer huanghe',
    });
    expect(headers).not.toHaveProperty('lesson-token');
    expect(sessions.lessonToken('7', 'huanghe')).toBeNull();
    expect(sessions.lessonToken('7', 'changjiang')).toBe('other');
  });

  it('treats entries from the on-lesson endpoint as active without a status field', () => {
    expect(
      hostAdapterFor(BrowserEnvironment.Pro).parseLessons({
        data: {
          onLessonClassrooms: [{ lessonId: 'lesson-without-status' }],
        },
      }),
    ).toMatchObject([{ id: 'lesson-without-status', status: 'active' }]);
  });

  it('uses classroom and course names from real on-lesson entries', () => {
    expect(
      hostAdapterFor(BrowserEnvironment.Pro).parseLessons({
        data: {
          onLessonClassrooms: [
            {
              lessonId: '1785336445811421568',
              classroomName: '2026秋-深度学习-0',
              courseName: '深度学习',
            },
          ],
        },
      }),
    ).toMatchObject([
      {
        id: '1785336445811421568',
        title: '2026秋-深度学习-0',
        status: 'active',
      },
    ]);
  });

  it('manages browser credentials, Set-Auth and lesson token expiry', async () => {
    let now = 1000;
    const savedTokens: (string | null)[] = [];
    const sessions = new SessionManager(
      {
        load: async () => ({
          cookieHeader: 'session=abc',
          bearerToken: 'browser-token',
          userId: '42',
        }),
        saveBearerToken: async (_environment, value) => {
          savedTokens.push(value);
        },
      },
      () => now,
    );
    expect(await sessions.headers(BrowserEnvironment.Standard)).toMatchObject({
      cookie: 'session=abc',
      authorization: 'Bearer browser-token',
    });
    await sessions.captureResponse(BrowserEnvironment.Standard, {
      status: 200,
      headers: { 'Set-Auth': 'fresh-token' },
      body: {},
    });
    expect(savedTokens).toEqual(['fresh-token']);
    sessions.setLessonToken(BrowserEnvironment.Standard, 'lesson-1', {
      lessonToken: 'lesson-token',
      expiresAt: 2000,
    });
    expect(
      await sessions.headers(BrowserEnvironment.Standard, 'lesson-1'),
    ).toMatchObject({
      authorization: 'Bearer fresh-token',
      'lesson-token': 'lesson-token',
    });
    now = 2000;
    expect(
      sessions.lessonToken('lesson-1', BrowserEnvironment.Standard),
    ).toBeNull();
    await sessions.captureResponse(BrowserEnvironment.Standard, {
      status: 401,
      headers: {},
      body: {},
    });
    expect(savedTokens).toEqual(['fresh-token', null]);
  });

  it('adopts browser bearer rotations without reverting a newer Set-Auth token', async () => {
    let browserToken: string | null = 'initial-token';
    const sessions = new SessionManager({
      load: async () => ({
        cookieHeader: 'session=abc',
        bearerToken: browserToken,
        userId: '42',
      }),
      // Model the real browser/local-storage race: persisting Set-Auth can lag
      // behind the next credential read.
      saveBearerToken: async () => {},
    });

    expect(await sessions.headers(BrowserEnvironment.Standard)).toMatchObject({
      authorization: 'Bearer initial-token',
    });

    browserToken = 'browser-rotated-token';
    expect(await sessions.headers(BrowserEnvironment.Standard)).toMatchObject({
      authorization: 'Bearer browser-rotated-token',
    });

    await sessions.captureResponse(BrowserEnvironment.Standard, {
      status: 200,
      headers: { 'Set-Auth': 'response-rotated-token' },
      body: {},
    });
    expect(await sessions.headers(BrowserEnvironment.Standard)).toMatchObject({
      authorization: 'Bearer response-rotated-token',
    });
  });

  it('reconnects while deduplicating messages across sockets', () => {
    const sockets: FakeSocket[] = [];
    let reconnect: (() => void) | undefined;
    const received: unknown[] = [];
    const manager = new LessonWebSocketManager(
      () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      undefined,
      {
        setTimeout: (callback) => {
          reconnect = callback;
          return callback;
        },
        clearTimeout: () => undefined,
      },
      10,
    );
    manager.connect({
      environment: BrowserEnvironment.Standard,
      lessonId: 'lesson-1',
      lessonToken: 'token',
      userId: '42',
      onMessage: (message) => received.push(message),
    });
    sockets[0]?.open();
    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}')).toMatchObject({
      op: 'hello',
      lessonid: 'lesson-1',
      auth: 'token',
    });

    sockets[0]?.message('{"eventId":"event-1","op":"unlockproblem"}');
    sockets[0]?.message('{"eventId":"event-1","op":"unlockproblem"}');
    sockets[0]?.serverClose();
    reconnect?.();
    sockets[1]?.message('{"eventId":"event-1","op":"unlockproblem"}');
    sockets[1]?.message('{"eventId":"event-2","op":"lessonfinished"}');

    expect(sockets).toHaveLength(2);
    expect(received).toHaveLength(2);
    manager.closeAll();
    expect(sockets[1]?.closed).toBe(true);
  });

  it('marks and redacts active HTTP traffic in the shared recorder', async () => {
    const recorder = new NetworkRecorder();
    const transport = new FetchHttpTransport(
      recorder,
      async () =>
        new Response(JSON.stringify({ lessonToken: 'response-secret' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    await transport.request({
      method: 'POST',
      url: 'https://www.yuketang.cn/api/v3/lesson/checkin',
      headers: { authorization: 'Bearer request-secret' },
      body: '{"lessonId":"1"}',
    });

    expect(recorder.entries[0]).toMatchObject({
      kind: 'http',
      source: 'active',
      requestHeaders: { authorization: '[REDACTED]' },
    });
    expect(JSON.stringify(recorder.entries[0])).not.toContain(
      'response-secret',
    );
  });

  it('does not replay an early deck from another lesson', async () => {
    const collector = new BrowserLessonCollector();
    await collector.observeHttp({
      url: 'https://www.yuketang.cn/api/v3/lesson/current?lesson_id=other',
      statusCode: 200,
      body: JSON.stringify({
        data: { current: { id: 'deck', slides: [{ id: 's1' }] } },
      }),
    });
    const events: unknown[] = [];
    collector.watchLesson('standard', 'lesson-1', null, (event) => {
      events.push(event);
    });
    expect(events).toEqual([]);
  });
  it('replays a presentation captured before the lesson watcher is registered', async () => {
    const collector = new BrowserLessonCollector();
    await collector.observeHttp({
      url: 'https://www.yuketang.cn/api/v3/lesson/presentation/fetch?presentation_id=p-1',
      statusCode: 200,
      body: JSON.stringify({
        data: {
          id: 'p-1',
          slides: [{ id: 's-1', imageUrl: 'https://img.test/s-1.png' }],
        },
      }),
    });
    const observations: unknown[] = [];
    collector.watchLesson('standard', 'lesson-1', null, (value) => {
      observations.push(value);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(observations).toContainEqual({
      type: 'presentation',
      presentation: expect.objectContaining({
        id: 'p-1',
        lessonId: 'lesson-1',
      }),
    });
  });
});

class FakeSocket implements LessonSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: string[] = [];
  closed = false;

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.onopen?.();
  }

  message(data: string): void {
    this.onmessage?.({ data });
  }

  serverClose(): void {
    this.onclose?.();
  }
}
