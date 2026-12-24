// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import {
  BrowserEnvironment,
  DefaultAppSettings,
  type DesktopApi,
  type LessonCollectionStatus,
} from '@ykt/contracts';
import AssistantPanel from '../../apps/desktop/renderer/src/components/AssistantPanel.vue';

let app: App | undefined;
const oldApi = window.yuketang;
afterEach(() => {
  app?.unmount();
  document.body.innerHTML = '';
  window.yuketang = oldApi;
});

it.each([
  [BrowserEnvironment.Pro, false],
  [BrowserEnvironment.Changjiang, false],
  [BrowserEnvironment.Changjiang, true],
  [BrowserEnvironment.Huanghe, false],
] as const)(
  'preserves classroom selection in %s with a manual change during connection: %s',
  verifyCollectionProgress,
);

async function verifyCollectionProgress(
  targetEnvironment: BrowserEnvironment,
  changeSelection: boolean,
) {
  const page = ref('problems');
  const environment = ref<BrowserEnvironment>(BrowserEnvironment.Pro);
  const host = document.createElement('div');
  const otherLesson = { id: 'other-lesson', title: 'Other', status: 'active' };
  let listener!: (status: LessonCollectionStatus) => void;
  let status: LessonCollectionStatus | null = null;
  const progress = (
    phase: LessonCollectionStatus['phase'],
    extra: Partial<LessonCollectionStatus> = {},
  ) => ({
    lessonId: 'lesson-1',
    environment: targetEnvironment,
    phase,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    receivedBytes: 0,
    slideCount: 0,
    problemCount: 0,
    detail: '',
    ...extra,
  });
  window.yuketang = {
    onNetworkEntryAdded: vi.fn(() => () => {}),
    onClassroomNotice: vi.fn(() => () => {}),
    onLessonCollectionStatusChanged: vi.fn((callback) => {
      listener = callback;
      return () => {};
    }),
    getLessonCollectionStatus: vi.fn(async () => status),
    getSettings: vi.fn(async () => ({
      ...DefaultAppSettings,
      autoJoinEnabled: false,
    })),
    listAiProfiles: vi.fn(async () => []),
    getUser: vi.fn(async () => null),
    listLessons: vi.fn(async () =>
      environment.value === BrowserEnvironment.Pro
        ? [
            { id: 'lesson-1', title: 'Test', status: 'active' },
            ...(changeSelection ? [otherLesson] : []),
          ]
        : [otherLesson],
    ),
    getNetworkSnapshot: vi.fn(async () => ({ entries: [] })),
    listProblems: vi.fn(async () => []),
    listPresentations: vi.fn(async () => []),
    connectLesson: vi.fn(async () => {
      if (changeSelection) {
        const options = host.querySelectorAll<HTMLInputElement>(
          'input[name="lesson"]',
        );
        options[1]!.click();
        await nextTick();
      }
      environment.value = targetEnvironment;
      await nextTick();
      status = progress('waiting');
      listener(status);
    }),
  } as unknown as DesktopApi;
  document.body.append(host);
  app = createApp({
    render: () =>
      h(AssistantPanel, {
        page: page.value as 'classroom',
        environment: environment.value,
        collapsed: false,
        runtime: undefined,
        browserUrl: undefined,
      }),
  });
  app.mount(host);
  await vi.waitFor(() =>
    expect(host.textContent).toContain('先在“课堂”页连接课堂'),
  );
  page.value = 'classroom';
  await nextTick();
  await vi.waitFor(() => expect(host.textContent).toContain('连接所选课堂'));
  const connect = [...host.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('连接所选课堂'),
  )!;
  await vi.waitFor(() => expect(connect.disabled).toBe(false));
  connect.click();
  if (changeSelection) {
    await vi.waitFor(() =>
      expect(
        host.querySelector<HTMLInputElement>('input[name="lesson"]')?.checked,
      ).toBe(true),
    );
    expect(window.yuketang.connectLesson).toHaveBeenCalledWith(
      BrowserEnvironment.Pro,
      'lesson-1',
    );
    expect(window.yuketang.listPresentations).toHaveBeenLastCalledWith(
      'other-lesson',
    );
    return;
  }
  await vi.waitFor(() => expect(host.textContent).toContain('已打开官方课堂'));
  expect(window.yuketang.connectLesson).toHaveBeenCalledWith(
    BrowserEnvironment.Pro,
    'lesson-1',
  );
  expect(window.yuketang.listPresentations).toHaveBeenLastCalledWith(
    'lesson-1',
  );
  page.value = 'problems';
  await nextTick();
  expect(host.textContent).not.toContain('先在“课堂”页连接课堂');
  expect(host.textContent).toContain('等待 PPT');
  listener(progress('receiving', { receivedBytes: 4096 }));
  await nextTick();
  expect(host.textContent).toContain('正在接收 PPT');
  expect(host.textContent).toContain('4.0 KB');
  listener(progress('network-error', { detail: 'net::ERR_TIMED_OUT' }));
  await nextTick();
  expect(host.textContent).toContain('网络或响应读取异常');
  expect(host.textContent).toContain('net::ERR_TIMED_OUT');
  listener(
    progress('format-error', { detail: '课件响应缺少 slides / pages 列表' }),
  );
  await nextTick();
  expect(host.textContent).toContain('课件格式异常');
  listener(progress('ready', { slideCount: 12, problemCount: 0 }));
  await nextTick();
  expect(host.textContent).toContain('12 页课件 · 0 道题目');
  expect(host.textContent).not.toContain('先在“课堂”页连接课堂');
  listener(
    progress('network-error', { lessonId: 'other', detail: 'wrong lesson' }),
  );
  await nextTick();
  expect(host.textContent).not.toContain('wrong lesson');
}
