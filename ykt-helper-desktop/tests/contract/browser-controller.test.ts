import { ToolPanelsController } from '../../apps/desktop/main/tool-panels-controller.js';
import { EventEmitter } from 'node:events';

import { BrowserEnvironment } from '@ykt/contracts';
import { describe, expect, it, vi } from 'vitest';

class FakeContents extends EventEmitter {
  static nextId = 1;
  readonly id = FakeContents.nextId++;
  readonly navigationHistory = {
    canGoBack: () => false,
    canGoForward: () => false,
    goBack: vi.fn(),
    goForward: vi.fn(),
  };
  readonly session = {
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
  };
  url = '';
  destroyed = false;
  windowOpenHandler: ((details: { url: string }) => unknown) | undefined;

  getURL(): string {
    return this.url;
  }

  getTitle(): string {
    return this.url ? new URL(this.url).hostname : '';
  }

  async loadURL(url: string): Promise<void> {
    this.emit('did-start-loading');
    this.url = url;
    this.emit('did-navigate');
    this.emit('did-stop-loading');
  }

  async capturePage(): Promise<{
    isEmpty(): boolean;
    toDataURL(): string;
  }> {
    const url = this.url;
    return {
      isEmpty: () => false,
      toDataURL: () =>
        `data:image/png;base64,${Buffer.from(url).toString('base64')}`,
    };
  }

  setWindowOpenHandler(handler: (details: { url: string }) => unknown): void {
    this.windowOpenHandler = handler;
  }

  open(url: string): FakeContents {
    const result = this.windowOpenHandler?.({ url }) as {
      action: string;
      createWindow?: (options: {
        webPreferences: object;
        webContents: FakeContents;
      }) => FakeContents;
    };
    if (result.action !== 'allow' || !result.createWindow) {
      throw new Error('Window was blocked.');
    }
    const suppliedContents = new FakeContents();
    const child = result.createWindow({
      webPreferences: {},
      webContents: suppliedContents,
    });
    if (child !== suppliedContents) {
      throw new Error(
        'Invalid webContents. Created window should be connected to webContents passed with options object.',
      );
    }
    void child.loadURL(url);
    return child;
  }

  reload(): void {}
  readonly focus = vi.fn();

  isDestroyed(): boolean {
    return this.destroyed;
  }

  close(): void {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

class FakeView {
  readonly webContents: FakeContents;
  readonly setBounds = vi.fn();
  readonly setVisible = vi.fn();
  visible = true;

  constructor(options?: { webContents?: FakeContents }) {
    this.webContents = options?.webContents ?? new FakeContents();
  }
}

vi.doMock('electron', () => ({ WebContentsView: FakeView }));

describe('embedded browser tabs', () => {
  it('reuses the lesson tab after the official page navigates to a slide', async () => {
    const { BrowserController } =
      await import('../../apps/desktop/main/browser-controller.js');
    const window = {
      contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
      getContentBounds: () => ({ width: 1180, height: 800 }),
      on: vi.fn(),
    };
    const controller = new BrowserController(window as never, vi.fn());
    await controller.navigate(
      'https://changjiang.yuketang.cn/lesson/fullscreen/v3/70/ppt/3',
    );
    await controller.openLesson(BrowserEnvironment.Changjiang, '7');
    const lessonTabId = controller.getState().activeTabId;
    await controller.navigate(
      'https://changjiang.yuketang.cn/lesson/fullscreen/v3/7/ppt/14',
    );

    await controller.openLesson(BrowserEnvironment.Changjiang, '7');

    const state = controller.getState();
    expect(state.tabs).toHaveLength(2);
    expect(state.activeTabId).toBe(lessonTabId);
  });

  it('keeps the opener when Yuketang creates a new page', async () => {
    const { BrowserController } =
      await import('../../apps/desktop/main/browser-controller.js');
    const children: FakeView[] = [];
    const window = {
      webContents: new FakeContents(),
      contentView: {
        addChildView: (view: FakeView) => children.push(view),
        removeChildView: (view: FakeView) => {
          const index = children.indexOf(view);
          if (index >= 0) children.splice(index, 1);
        },
      },
      getContentBounds: () => ({ width: 1180, height: 800 }),
      on: vi.fn(),
    };
    const controller = new BrowserController(window as never, vi.fn());
    await controller.start(BrowserEnvironment.Pro);
    const original = controller.getState();

    const lessonUrl = 'https://pro.yuketang.cn/lesson/fullscreen/v3/7';
    (controller.webContents as unknown as FakeContents).open(lessonUrl);

    const opened = controller.getState();
    expect(opened.tabs).toHaveLength(2);
    expect(opened.url).toBe(lessonUrl);
    expect(children).toHaveLength(1);

    controller.activateTab(original.activeTabId);
    expect(controller.getState().url).toBe('https://pro.yuketang.cn/web');

    await controller.closeTab(opened.activeTabId);
    expect(controller.getState().tabs).toHaveLength(1);
  });

  it('opens a standard diagnostic home page and replaces the final deleted page', async () => {
    const { BrowserController } =
      await import('../../apps/desktop/main/browser-controller.js');
    const children: FakeView[] = [];
    const window = {
      webContents: new FakeContents(),
      contentView: {
        addChildView: (view: FakeView) => children.push(view),
        removeChildView: (view: FakeView) => {
          const index = children.indexOf(view);
          if (index >= 0) children.splice(index, 1);
        },
      },
      getContentBounds: () => ({ width: 1180, height: 800 }),
      on: vi.fn(),
    };
    const controller = new BrowserController(window as never, vi.fn());
    await controller.start(BrowserEnvironment.Pro);
    const firstTabId = controller.getState().activeTabId;

    await controller.newTab();

    const created = controller.getState();
    expect(created.tabs).toHaveLength(2);
    expect(created.environment).toBe(BrowserEnvironment.Standard);
    expect(created.url).toBe('https://www.yuketang.cn/v2/web/index');
    const createdTabId = created.activeTabId;

    await controller.closeTab(firstTabId);
    expect(controller.getState().tabs).toHaveLength(1);
    expect(controller.getState().activeTabId).toBe(createdTabId);

    await controller.closeTab(createdTabId);
    const replacement = controller.getState();
    expect(replacement.tabs).toHaveLength(1);
    expect(replacement.activeTabId).not.toBe(createdTabId);
    expect(replacement.environment).toBe(BrowserEnvironment.Standard);
    expect(replacement.url).toBe('https://www.yuketang.cn/v2/web/index');
    expect(children).toHaveLength(1);
  });

  it('opens ended lessons on the classroom overview page', async () => {
    const { BrowserController } =
      await import('../../apps/desktop/main/browser-controller.js');
    const window = {
      webContents: new FakeContents(),
      contentView: {
        addChildView: vi.fn(),
        removeChildView: vi.fn(),
      },
      getContentBounds: () => ({ width: 1180, height: 800 }),
      on: vi.fn(),
    };
    const controller = new BrowserController(window as never, vi.fn());
    await controller.start(BrowserEnvironment.Pro);

    await controller.openLesson(
      BrowserEnvironment.Pro,
      '1764118559357124352',
      'ended',
    );

    expect(controller.getState().url).toBe(
      'https://pro.yuketang.cn/m/v2/lesson/student/1764118559357124352/overview',
    );
  });

  it('captures the active official web view for AI context', async () => {
    const { BrowserController } =
      await import('../../apps/desktop/main/browser-controller.js');
    const window = {
      webContents: new FakeContents(),
      contentView: {
        addChildView: vi.fn(),
        removeChildView: vi.fn(),
      },
      getContentBounds: () => ({ width: 1180, height: 800 }),
      on: vi.fn(),
    };
    const controller = new BrowserController(window as never, vi.fn());
    const pageUrl =
      'https://pro.yuketang.cn/m/v2/lesson/student/1764118559357124352/presentation/1764119402101849856';
    await controller.navigate(pageUrl);

    await expect(controller.captureCurrentPage()).resolves.toBe(
      `data:image/png;base64,${Buffer.from(pageUrl).toString('base64')}`,
    );
  });
});

describe('web area layout', () => {
  async function createController() {
    const children: FakeView[] = [];
    const window = {
      webContents: new FakeContents(),
      contentView: {
        addChildView: (view: FakeView) => children.push(view),
        removeChildView: (view: FakeView) => {
          const index = children.indexOf(view);
          if (index >= 0) children.splice(index, 1);
        },
      },
      getContentBounds: () => ({ width: 1180, height: 800 }),
      on: vi.fn(),
    };
    const onStateChanged = vi.fn();
    return {
      window,
      children,
      onStateChanged,
      activeView: () => {
        const view = children.at(-1);
        if (!view) throw new Error('No active view.');
        return view;
      },
      controller: new (
        await import('../../apps/desktop/main/browser-controller.js')
      ).BrowserController(window as never, onStateChanged),
    };
  }

  it('falls back to constant bounds before the first measurement', async () => {
    const { activeView } = await createController();
    expect(activeView().setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 104,
      width: 1180,
      height: 696,
    });
    expect(activeView().setVisible).toHaveBeenLastCalledWith(true);
  });

  it('applies measured bounds verbatim', async () => {
    const { controller, activeView } = await createController();
    const measured = { x: 0, y: 128, width: 640, height: 429 };
    controller.setWebAreaBounds(measured);
    expect(activeView().setBounds).toHaveBeenLastCalledWith(measured);
    expect(activeView().setVisible).toHaveBeenLastCalledWith(true);
  });

  it('hides the view when the measured area collapses to zero', async () => {
    const { controller, activeView } = await createController();
    controller.setWebAreaBounds({ x: 0, y: 128, width: 0, height: 429 });
    expect(activeView().setVisible).toHaveBeenLastCalledWith(false);

    controller.setWebAreaBounds({ x: 0, y: 128, width: 640, height: 429 });
    expect(activeView().setVisible).toHaveBeenLastCalledWith(true);
  });

  it('keeps multiple floating tools above new and replacement pages without shrinking the webpage', async () => {
    const { controller, children, window } = await createController();
    const page = children[0]!;
    const views: FakeView[] = [];
    const panels = new ToolPanelsController(
      window as never,
      () => {
        const view = new FakeView();
        views.push(view);
        return view as never;
      },
      () => controller.refreshLayout(),
    );
    controller.attachToolPanels(panels);
    controller.controlToolPanel({ action: 'open', id: 'settings' });
    controller.controlToolPanel({ action: 'open', id: 'network' });
    expect(
      controller.getState().panels?.filter((panel) => panel.visible),
    ).toHaveLength(2);
    expect(page.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 104,
      width: 1180,
      height: 696,
    });
    await controller.newTab();
    expect(children.at(-1)).toBe(views[1]);
    for (const tab of [...controller.getState().tabs])
      await controller.closeTab(tab.id);
    expect(children.at(-1)).toBe(views[1]);
    controller.destroy();
    for (const view of views) expect(view.webContents.isDestroyed()).toBe(true);
  });

  it('rejects malformed measured bounds', async () => {
    const { controller } = await createController();
    expect(() =>
      controller.setWebAreaBounds({ x: 0, y: 128, width: -1, height: 429 }),
    ).toThrow('Invalid web area bounds.');
    expect(() =>
      controller.setWebAreaBounds({ x: 0, y: 128, width: 1.5, height: 429 }),
    ).toThrow('Invalid web area bounds.');
  });

  it('reports panel collapse state and re-lays out on toggles', async () => {
    const { controller, activeView, onStateChanged } = await createController();
    expect(controller.getState()).toMatchObject({
      assistantPanelCollapsed: true,
      networkLabCollapsed: true,
    });

    controller.setAssistantPanelCollapsed(true);
    expect(controller.getState().assistantPanelCollapsed).toBe(true);
    expect(activeView().setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 104,
      width: 1180,
      height: 696,
    });

    controller.setNetworkLabCollapsed(true);
    expect(controller.getState().networkLabCollapsed).toBe(true);
    expect(activeView().setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 104,
      width: 1180,
      height: 696,
    });
    expect(onStateChanged).toHaveBeenCalled();
  });
});
