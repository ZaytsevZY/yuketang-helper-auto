// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import {
  BrowserEnvironment,
  DefaultAppSettings,
  type DesktopApi,
  type ClassroomTimelineEntry,
} from '@ykt/contracts';
import AssistantPanel from '../../apps/desktop/renderer/src/components/AssistantPanel.vue';

let app: App;
const previous = window.yuketang;
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  window.yuketang = previous;
});

function mount(list: DesktopApi['listClassroomTimeline']) {
  const host = document.createElement('div');
  const navigate = vi.fn();
  const active = ref(true);
  const problem = {
    id: 'q',
    lessonId: 'one',
    presentationId: 'deck',
    slideId: 'second',
    prompt: '示例题干',
    type: 'single-choice',
    status: 'locked',
    options: [],
    blanks: [],
    result: null,
  };
  let notify!: Parameters<DesktopApi['onClassroomNotice']>[0];
  window.yuketang = {
    onNetworkEntryAdded: () => () => {},
    onClassroomNotice: (listener: typeof notify) => {
      notify = listener;
      return () => {};
    },
    onLessonCollectionStatusChanged: () => () => {},
    getLessonCollectionStatus: async () => null,
    getSettings: async () => DefaultAppSettings,
    listAiProfiles: async () => [],
    getUser: async () => null,
    getNetworkSnapshot: async () => ({ entries: [] }),
    listLessons: async () =>
      ['one', 'two'].map((id) => ({ id, title: id, status: 'active' })),
    listProblems: async () => [problem],
    listPresentations: async () => [
      {
        id: 'deck',
        title: '第一章',
        lessonId: 'one',
        slides: [{ id: 'first' }, { id: 'second', problem }],
      },
    ],
    listClassroomTimeline: list,
  } as unknown as DesktopApi;
  app = createApp({
    render: () =>
      h(AssistantPanel, {
        environment: BrowserEnvironment.Pro,
        collapsed: false,
        runtime: undefined,
        browserUrl: undefined,
        automationOwner: false,
        page: 'classroom',
        active: active.value,
        onSelectPage: navigate,
      }),
  });
  document.body.append(host);
  app.mount(host);
  const click = (label: string) => {
    const button = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.timeline button'),
    ).find((el) => el.textContent?.trim() === label);
    expect(button).toBeDefined();
    button!.click();
  };
  return {
    host,
    click,
    navigate,
    active,
    notify: () =>
      notify({
        lessonId: 'one',
        kind: 'classroom-notification',
        detail: '摘要',
        title: '课堂通知',
        occurredAt: 1,
        dedupeKey: 'n',
      }),
  };
}

it('filters notifications, renders untrusted text literally and routes through the resolved question binding', async () => {
  const body = '<img src=x onerror=alert(1)>\n' + '课后复习'.repeat(50);
  const rows: ClassroomTimelineEntry[] = [
    {
      id: 1,
      kind: 'notification',
      occurredAt: 1710000000000,
      title: '课堂通知',
      detail: body,
    },
    {
      id: 2,
      kind: 'problem',
      occurredAt: 1710000000000,
      title: '题目发布',
      detail: '作答时间 30 秒',
      problemId: 'q',
      presentationId: 'wrong',
      slideId: 'old',
    },
  ];
  const { host, click, navigate } = mount(async () => rows);
  await vi.waitFor(() => expect(host.textContent).toContain('示例题干'));
  expect(host.querySelector('.timeline img')).toBeNull();
  expect(host.querySelector('.timeline .preview')?.textContent).toContain(body);
  click('展开全文');
  await nextTick();
  expect(host.querySelector('.timeline .preview')).toBeNull();
  click('通知');
  await nextTick();
  expect(host.textContent).not.toContain('示例题干');
  click('题目');
  await nextTick();
  expect(host.textContent).not.toContain('课后复习');
  click('查看题目');
  expect(navigate).toHaveBeenCalledWith('problems', {
    kind: 'problem',
    origin: 'classroom',
    environment: 'pro',
    lessonId: 'one',
    problemId: 'q',
  });
  click('课件第 2 页');
  expect(navigate).toHaveBeenCalledWith('courseware', {
    kind: 'slide',
    origin: 'classroom',
    environment: 'pro',
    lessonId: 'one',
    presentationId: 'deck',
    slideId: 'second',
  });
});

it('ignores stale reads when changing lessons and refreshes on notice even with no popup', async () => {
  const row = (detail: string): ClassroomTimelineEntry => ({
    id: 1,
    kind: 'notification',
    occurredAt: null,
    title: '课堂通知',
    detail,
  });
  let pending = false;
  let resolve!: (rows: ClassroomTimelineEntry[]) => void;
  const list = vi.fn(async (_env: BrowserEnvironment, id: string) => {
    if (id === 'two') return [row('第二课堂')];
    if (pending)
      return new Promise<ClassroomTimelineEntry[]>((done) => {
        resolve = done;
      });
    return [row('第一课堂')];
  });
  const { host, notify } = mount(list);
  await vi.waitFor(() => expect(host.textContent).toContain('第一课堂'));
  pending = true;
  notify();
  await nextTick();
  expect(resolve).toBeDefined();
  host.querySelectorAll<HTMLInputElement>('input[name=lesson]')[1]!.click();
  await vi.waitFor(() => expect(host.textContent).toContain('第二课堂'));
  resolve([row('过期数据')]);
  await nextTick();
  expect(host.textContent).not.toContain('过期数据');
  expect(host.textContent).not.toContain('第一课堂');
  expect(list).toHaveBeenLastCalledWith('pro', 'two');
});
