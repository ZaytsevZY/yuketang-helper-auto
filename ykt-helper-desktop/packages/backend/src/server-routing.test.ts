import { BrowserLessonCollector, YuketangActiveClient } from '@ykt/routing';
import { expect, it, onTestFinished } from 'vitest';
import { createBackendRuntime } from './runtime.js';

it('keeps Changjiang and Huanghe classroom lists and matching deck IDs separate', async () => {
  const collector = new BrowserLessonCollector();
  const activeClient = new YuketangActiveClient({
    credentials: {
      load: async () => ({ cookieHeader: '', bearerToken: null, userId: null }),
    },
    browserCollector: collector,
    transport: {
      request: async ({ url }) => {
        const { hostname } = new URL(url);
        const lessonId = hostname === 'huanghe.yuketang.cn' ? '7' : '8';
        return {
          status: 200,
          headers: {},
          body: {
            data: {
              onLessonClassrooms: [
                { lessonId, presentationId: 9, title: hostname },
              ],
            },
          },
        };
      },
    },
    socketFactory: () => {
      throw new Error('Unexpected native connection');
    },
  });
  const runtime = createBackendRuntime({ activeClient });
  await runtime.start();
  onTestFinished(() => runtime.stop());
  const facade = runtime.facade;
  for (const [server, id] of [
    ['changjiang', '8'],
    ['huanghe', '7'],
  ] as const) {
    await facade.refreshLessons(server);
    await facade.connectLesson(server, id);
  }
  expect((await facade.listLessons('changjiang')).map((l) => l.id)).toEqual([
    '8',
  ]);
  expect((await facade.listLessons('huanghe')).map((l) => l.id)).toEqual(['7']);
  expect(await facade.listLessons('pro')).toEqual([]);
  await collector.observeHttp({
    url: 'https://huanghe.yuketang.cn/api/v3/lesson/presentation/fetch?presentation_id=9',
    statusCode: 200,
    body: JSON.stringify({ data: { id: 9, slides: [{ id: 11 }] } }),
  });
  await collector.observeWebSocket({
    requestId: 'hh',
    direction: 'sent',
    payload: '{"op":"hello","lessonid":7}',
  });
  await collector.observeWebSocket({
    requestId: 'hh',
    direction: 'received',
    payload: '{"op":"showpresentation","presentation":9,"slideindex":1}',
  });
  expect(await facade.listPresentations('7')).toMatchObject([
    { id: '9', teacherPage: 1 },
  ]);
  expect(await facade.listPresentations('8')).toEqual([]);
  await expect(activeClient.listAssignments('huanghe')).rejects.toThrow(
    '荷塘雨课堂',
  );
});
