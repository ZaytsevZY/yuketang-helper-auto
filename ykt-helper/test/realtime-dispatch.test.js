import assert from 'node:assert/strict';
import test from 'node:test';

const loadRealtimeDispatch = () => import('../src/core/realtime-dispatch.js');

test('sends mobile realtime problem events through the notification-only path', async () => {
  const { dispatchRealtimeMessage } = await loadRealtimeDispatch();
  const calls = [];

  const result = dispatchRealtimeMessage({
    op: 'unlockproblem',
    problem: 'problem-101',
    sid: 'slide-5',
  }, {
    getRuntimeMode: () => 'mobile-reminder',
    handlers: {
      onUnlockProblem(problem, options) {
        calls.push({ problem, options });
      },
    },
  });

  assert.equal(result.realtime.kind, 'unlockproblem');
  assert.equal(result.notificationOnly, true);
  assert.deepEqual(calls, [{
    problem: { op: 'unlockproblem', problem: 'problem-101', sid: 'slide-5', prob: 'problem-101' },
    options: { notificationOnly: true },
  }]);
});

test('keeps desktop realtime events on the normal action path', async () => {
  const { dispatchRealtimeMessage } = await loadRealtimeDispatch();
  const calls = [];

  dispatchRealtimeMessage({ op: 'fetchtimeline', timeline: [{ type: 'problem' }] }, {
    getRuntimeMode: () => 'desktop',
    handlers: {
      onFetchTimeline(timeline, options) {
        calls.push({ timeline, options });
      },
    },
  });

  assert.deepEqual(calls, [{
    timeline: [{ type: 'problem' }],
    options: { notificationOnly: false },
  }]);
});

test('routes teacher display updates without generating publication reminders', async () => {
  const { dispatchRealtimeMessage } = await loadRealtimeDispatch();
  const { TeacherDisplay } = await import('../src/core/live-classroom.js');
  const display = new TeacherDisplay();
  const send = message => dispatchRealtimeMessage(message, { handlers: {
    onLiveEvent(event) { display.apply(event); },
    onPublishEvent() { assert.fail('navigation is not publication'); },
  } });
  send({ op: 'hello', presentation: 7, slideindex: 1 });
  assert.equal(display.page, 1);
  send({ op: 'slidenav', slide: { si: 2 } });
  assert.equal(display.page, 2);
  send({ op: 'slide', slideindex: 0 });
  assert.equal(display.page, 2);
  send({ op: 'showfinished', event: { code: 'SHOW_FINISH' } });
  assert.equal(display.page, null);
});

test('deduplicates extension frames and isolates questions by lesson and id', async () => {
  const { dispatchRealtimeMessage } = await loadRealtimeDispatch();
  const { extendProblemTime } = await import('../src/state/problem-timing.js');
  const state = { lessonId: '7', startTime: 1000, endTime: 5000 };
  const statuses = new Map([[11, state]]);
  const { realtime } = dispatchRealtimeMessage({ op: 'extendtime', problem: { prob: '11', extend: 10 } });
  assert.equal(extendProblemTime(statuses, '8', realtime, 2000), false);
  assert.equal(extendProblemTime(statuses, '7', realtime, 2000), true);
  assert.equal(extendProblemTime(statuses, '7', realtime, 2100), false);
  assert.equal(state.endTime, 15000);
});

test('only notifies the picked user, including in mobile reminder mode', async () => {
  const { dispatchRealtimeMessage } = await loadRealtimeDispatch();
  const { liveReminder } = await import('../src/core/live-classroom.js');
  const { realtime, notificationOnly } = dispatchRealtimeMessage({
    op: 'callpaused', uid: 42, event: { code: 'RANDOM_PICK' },
  }, { getRuntimeMode: () => 'mobile-reminder' });
  assert.equal(notificationOnly, true);
  assert.equal(liveReminder(realtime, '7', null), null);
  assert.equal(liveReminder(realtime, '7', '43'), null);
  assert.equal(liveReminder(realtime, '7', '42').kind, 'random-pick');
});
