import { BrowserEnvironment, type ClassroomNotice } from '@ykt/contracts';
import { BrowserLessonCollector, YuketangActiveClient } from '@ykt/routing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createBackendRuntime } from './runtime.js';

describe('classroom publish lifecycle', () => {
  it('discards pending publishes when the lesson ends before the presentation loads', async () => {
    const fixture = await createFixture();
    await fixture.publish('11');
    await fixture.finish();
    const noticesAtFinish = [...fixture.notices];

    await fixture.loadPresentation();

    expect(fixture.notices).toEqual(noticesAtFinish);
    expect(fixture.notices.at(-1)?.kind).toBe('lesson-finished');
    expect(fixture.runtime.lessons.getSession('7')?.lesson.status).toBe(
      'ended',
    );
    expect(await fixture.runtime.facade.getProblem('11')).toMatchObject({
      id: '11',
      prompt: 'Question 11',
    });
  });

  it.each(['before', 'after'] as const)(
    'ignores late publishes received %s the presentation loads in an ended lesson',
    async (arrival) => {
      const fixture = await createFixture();
      await fixture.finish();
      const noticesAtFinish = [...fixture.notices];

      if (arrival === 'before') await fixture.publish('11');
      await fixture.loadPresentation();
      if (arrival === 'after') await fixture.publish('11');

      expect(fixture.notices).toEqual(noticesAtFinish);
      expect(await fixture.runtime.facade.listProblems('7')).toHaveLength(2);
    },
  );

  it('stops an in-progress replay when the lesson ends between publishes', async () => {
    const fixture = await createFixture();
    await fixture.publish('11');
    await fixture.publish('12');
    const storage = fixture.runtime.dataStore;
    const appendLog = storage.appendLog.bind(storage);
    vi.spyOn(storage, 'appendLog').mockImplementation(async (entry) => {
      await appendLog(entry);
      if (
        entry.message === '已应用题目发布事件到状态机。' &&
        entry.details?.problemId === '11'
      ) {
        await fixture.finish();
      }
    });

    await fixture.loadPresentation();

    expect(fixture.notices.map((notice) => notice.kind)).toEqual([
      'assessment-publish',
      'assessment-publish',
      'problem-start',
      'lesson-finished',
    ]);
    expect(await fixture.runtime.facade.listProblems('7')).toHaveLength(2);
  });

  it('tracks the teacher independently through a late join, revisits and end of show', async () => {
    const { runtime, receive, loadPresentation, notices } =
      await createFixture();
    const page = async () =>
      (await runtime.facade.listPresentations('7'))[0]?.teacherPage;
    await receive({
      op: 'hello',
      presentation: 8,
      slideindex: 1,
      timeline: [
        { type: 'slide', pres: 9, si: 1, dt: 100 },
        { type: 'slide', pres: 9, si: 2, dt: 101 },
        { type: 'problem', prob: 11, limit: 100 },
      ],
    });
    await loadPresentation();
    expect(await page()).toBe(2);
    await receive({ op: 'slide', slideindex: 1, dt: 99 });
    await receive({ op: 'slide', slideindex: 999 });
    await receive({ op: 'slidenav', lessonid: 77, slide: { si: 1 } });
    expect(await page()).toBe(2);
    const turn = { op: 'slidenav', slide: { si: 1 } };
    await receive(turn);
    expect(await page()).toBe(1);
    await receive({ op: 'slide', slideindex: 2 });
    expect(await page()).toBe(2);
    await receive(turn);
    expect(await page()).toBe(1);
    await receive({ op: 'showfinished', event: { code: 'SHOW_FINISH' } });
    expect(await page()).toBeUndefined();
    expect((await runtime.facade.listLessons())[0]?.status).toBe('active');
    await receive({ op: 'showpresentation', presentation: 9, slideindex: 2 });
    expect(await page()).toBe(2);
    await receive({ op: 'showpresentation', presentation: 10, slideindex: 1 });
    expect(await page()).toBeUndefined();
    expect(notices).toEqual([]);
    await receive({ op: 'hello', message: 'lesson finished' });
    await receive({ op: 'showpresentation', presentation: 9, slideindex: 1 });
    expect(await page()).toBeUndefined();
    expect(notices.map((n) => n.kind)).toEqual(['lesson-finished']);
  });

  it('uses the connected deck for page-only frames and clears it on disconnect', async () => {
    const { runtime, receive, loadPresentation, disconnect } =
      await createFixture();
    await loadPresentation();
    await receive({ op: 'slide', slideindex: 2 });
    expect((await runtime.facade.listPresentations('7'))[0]?.teacherPage).toBe(
      2,
    );
    await disconnect();
    expect(
      (await runtime.facade.listPresentations('7'))[0]?.teacherPage,
    ).toBeUndefined();
    expect((await runtime.facade.listLessons())[0]?.status).toBe('active');
  });

  it('extends only the matching round and preserves extensions across timeline replay', async () => {
    const { runtime, receive, loadPresentation, finish } =
      await createFixture();
    const dt = Date.now();
    const problem = { prob: 11, dt, limit: 30 };
    const deadline = async () =>
      (await runtime.facade.getProblem('11')).deadlineAt;
    await receive({ op: 'unlockproblem', problem });
    await receive({
      op: 'extendtime',
      eventId: 'first',
      problem: { prob: 11, extend: 5 },
    });
    await loadPresentation();
    expect(await deadline()).toBe(dt + 35000);
    await receive({
      op: 'extendtime',
      eventId: 'first',
      problem: { prob: 11, extend: 5 },
    });
    await receive({
      op: 'extendtime',
      eventId: 'second',
      problem: { extend: '5' },
    });
    await receive({
      op: 'fetchtimeline',
      timeline: [{ type: 'problem', ...problem }],
    });
    expect(await deadline()).toBe(dt + 40000);
    await receive({ op: 'unlockproblem', problem: { ...problem, prob: 12 } });
    await receive({ op: 'extendtime', problem: { extend: 60 } });
    await receive({ op: 'extendtime', problem: { prob: 11, extend: -1 } });
    await receive({
      op: 'extendtime',
      problem: { prob: 11, extend: 60, dt: dt - 1000 },
    });
    expect(await deadline()).toBe(dt + 40000);
    expect((await runtime.facade.getProblem('12')).deadlineAt).toBe(dt + 30000);
    await receive({ op: 'problemanswered', problemId: 11, answer: ['A'] });
    await receive({ op: 'extendtime', problem: { prob: 11, extend: 2 } });
    expect(await runtime.facade.getProblem('11')).toMatchObject({
      status: 'answered',
      deadlineAt: dt + 42000,
    });
    await finish();
    await receive({ op: 'extendtime', problem: { prob: 11, extend: 30 } });
    expect(await deadline()).toBe(dt + 42000);
  });

  it('merges live and restored events without replaying historical actions', async () => {
    const { receive, notices, runtime, loadPresentation, finish } =
      await createFixture();
    const list = () =>
      runtime.facade.listClassroomTimeline(BrowserEnvironment.Standard, '7');
    const dt = Date.now() - 5000;
    const question = {
      type: 'problem',
      prob: 11,
      pres: 9,
      sid: 'slide-11',
      dt,
      limit: 60,
    };
    const timeline = [
      { type: 'event', code: 'LESSON_START', dt: Math.floor(dt / 1000) - 5 },
      {
        type: 'event',
        code: 'SHOW_PRESENTATION',
        pres: 9,
        dt: dt - 3000,
        title: '章节一',
      },
      { type: 'slide', pres: 9, si: 2, dt: dt - 2000 },
      question,
      { type: 'notification', lessonId: 'another', content: 'wrong lesson' },
      null,
    ];
    await receive({ op: 'hello', timeline });
    await receive({ op: 'hello', timeline });
    await loadPresentation();
    expect(notices).toEqual([]);
    expect((await runtime.facade.getProblem('11')).status).toBe('locked');
    expect((await list()).map((item) => item.title)).toEqual([
      '题目发布',
      '课件开始放映',
      '开始上课',
    ]);
    expect((await list())[0]).toMatchObject({
      problemId: '11',
      presentationId: '9',
      slideId: 'slide-11',
      occurredAt: dt,
      detail: '作答时间 60 秒',
    });
    await receive({
      op: 'unlockproblem',
      eventId: 'live-id',
      problem: question,
    });
    await receive({ op: 'fetchtimeline', timeline });
    await receive({
      op: 'extendtime',
      eventId: 'more',
      problem: { prob: 11, extend: 15 },
    });
    await receive({
      op: 'extendtime',
      eventId: 'more',
      problem: { prob: 11, extend: 15 },
    });
    await receive({
      op: 'showfinished',
      event: { code: 'SHOW_FINISH', dt: Date.now() },
    });
    await finish();
    await receive({ op: 'notification', notifications: [{ content: 'late' }] });
    expect((await list()).map((item) => item.title)).toEqual([
      '课堂结束',
      '课件结束放映',
      '答题延时',
      '题目发布',
      '课件开始放映',
      '开始上课',
    ]);
    expect(
      await runtime.facade.listClassroomTimeline(BrowserEnvironment.Pro, '7'),
    ).toEqual([]);
    expect(
      await runtime.facade.listClassroomTimeline(
        BrowserEnvironment.Standard,
        '8',
      ),
    ).toEqual([]);
  });

  it('retains individual notification bodies only in the timeline and filters invalid items', async () => {
    const { receive, notices, runtime } = await createFixture();
    const dt = Date.now();
    const batch = {
      op: 'notification',
      messageId: 'm',
      notifications: [
        { code: 'text', content: '第一条通知', dt },
        {
          code: 'text',
          content: '<b>换教室</b>\n明天',
          dt: dt + 1,
          auth: 'raw-value',
        },
        { code: 'location_checkin_need_sign', dt: dt + 2 },
        null,
        {},
        { content: { nested: true } },
      ],
    };
    await receive(batch);
    await receive(batch);
    await receive({ ...batch, lessonid: '8', messageId: 'unrelated' });
    const items = await runtime.facade.listClassroomTimeline(
      BrowserEnvironment.Standard,
      '7',
    );
    expect(items.map((item) => item.detail)).toEqual([
      '请在雨课堂完成位置签到。',
      '<b>换教室</b>\n明天',
      '第一条通知',
    ]);
    expect(JSON.stringify(items)).not.toContain('raw-value');
    expect(JSON.stringify(notices)).not.toContain('换教室');
    expect(JSON.stringify(await runtime.facade.listLogs())).not.toContain(
      '换教室',
    );
  });

  it('retains the newest 300 events when a long snapshot arrives out of order', async () => {
    const { receive, runtime } = await createFixture();
    const timeline = Array.from({ length: 310 }, (_, i) => ({
      type: 'notification',
      content: '消息' + i,
      dt: 1700000000 + i,
    })).reverse();
    await receive({ op: 'showpresentation', timeline });
    const rows = await runtime.facade.listClassroomTimeline(
      BrowserEnvironment.Standard,
      '7',
    );
    expect(rows).toHaveLength(300);
    expect(rows.at(-1)?.detail).toBe('消息10');
    expect(rows[0]?.occurredAt).toBe(1700000309000);
  });

  it('notifies only the selected account and does not forward untrusted notification content', async () => {
    const { receive, notices, finish } = await createFixture();
    const pick = {
      op: 'callpaused',
      uid: 42,
      event: { code: 'RANDOM_PICK', dt: Date.now() },
    };
    await receive({ ...pick, uid: '43' });
    await receive({ ...pick, event: { code: 'OTHER' } });
    await receive({ ...pick, lessonId: '8' });
    expect(notices).toHaveLength(0);
    await receive(pick);
    await receive(pick);
    await receive({
      op: 'notification',
      notifications: [
        { code: 'location_checkin_need_sign', content: 'secret' },
      ],
    });
    expect(notices.map((n) => n.kind)).toEqual([
      'random-pick',
      'classroom-notification',
    ]);
    expect(JSON.stringify(notices)).not.toContain('secret');
    await finish();
    await receive({ ...pick, eventId: 'late' });
    expect(notices.at(-1)?.kind).toBe('lesson-finished');
  });
});

async function createFixture() {
  const notices: ClassroomNotice[] = [];
  const collector = new BrowserLessonCollector();
  const activeClient = new YuketangActiveClient({
    credentials: {
      load: async () => ({
        cookieHeader: 'session=fixture',
        bearerToken: null,
        userId: '42',
      }),
    },
    transport: {
      request: async () => ({
        status: 200,
        headers: {},
        body: {
          data: {
            onLessonClassrooms: [
              {
                lessonId: 7,
                classroomId: 8,
                presentationId: 9,
                title: 'Active lesson',
                status: 1,
              },
            ],
          },
        },
      }),
    },
    browserCollector: collector,
    socketFactory: () => {
      throw new Error('Browser collection must not create a classroom socket.');
    },
  });
  const runtime = createBackendRuntime({
    activeClient,
    onClassroomNotice: (notice) => notices.push(notice),
  });
  await runtime.start();
  onTestFinished(() => runtime.stop());
  await runtime.facade.refreshLessons(BrowserEnvironment.Standard);
  await runtime.facade.connectLesson(BrowserEnvironment.Standard, '7');
  await collector.observeWebSocket({
    requestId: 'browser-ws',
    direction: 'sent',
    payload: JSON.stringify({ op: 'hello', lessonid: 7 }),
  });

  const receive = (message: Record<string, unknown>) =>
    collector.observeWebSocket({
      requestId: 'browser-ws',
      direction: 'received',
      payload: JSON.stringify(message),
    });

  return {
    receive,
    disconnect: () =>
      collector.observeWebSocket({
        requestId: 'browser-ws',
        direction: 'closed',
        payload: null,
      }),
    runtime,
    notices,
    publish: (problemId: string) =>
      receive({ op: 'probleminfo', problemid: problemId }),
    finish: () => receive({ op: 'lessonfinished' }),
    loadPresentation: () =>
      collector.observeHttp({
        url: 'https://www.yuketang.cn/api/v3/lesson/presentation/fetch?presentation_id=9',
        statusCode: 200,
        body: JSON.stringify({
          data: {
            id: 9,
            title: 'Presentation',
            slides: ['11', '12'].map((problemId) => ({
              id: `slide-${problemId}`,
              problem: {
                problemId,
                problemType: 1,
                content: `Question ${problemId}`,
                options: ['One', 'Two'],
              },
            })),
          },
        }),
      }),
  };
}
