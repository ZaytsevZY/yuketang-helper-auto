import { ToolPanelsController } from './tool-panels-controller.js';
import { AccountManager } from './account-manager.js';
import { AssignmentAssets } from './assignment-assets.js';
import { openAssignmentAnswerWindow } from './assignment-answer-window.js';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  app,
  BrowserWindow,
  WebContentsView,
  screen,
  dialog,
  ipcMain,
  Menu,
  Notification,
  powerSaveBlocker,
  shell,
  type WebContents,
} from 'electron';
import { createBackendRuntime, type BackendRuntime } from '@ykt/backend';
import {
  BrowserEnvironment,
  BrowserTargets,
  IpcChannel,
  isBrowserEnvironment,
  isCourseProgressRangeMonths,
  parseLessonPage,
  isWebAreaBounds,
  isToolPanelAction,
  type AccountState,
  type AnswerInput,
  type ConnectAiProfileInput,
  type ClassroomSimulationAction,
  type GenerateAnswerProposalInput,
  type RecognizeSlideInput,
  type TranslateTextInput,
  type UpdateAiProfileSelectionInput,
  type NewAppLogEntry,
  type NoticeDeliveryReport,
} from '@ykt/contracts';
import { BrowserLessonCollector, YuketangActiveClient } from '@ykt/routing';
import {
  DiskResourceCache,
  FileSecretStore,
  SqliteAppDataStore,
} from '@ykt/storage';
import electronSquirrelStartup from 'electron-squirrel-startup';

import { BrowserController } from './browser-controller.js';
import { isClassroomUrl } from './browser-policy.js';
import { createDesktopCliHandler } from './cli-handler.js';
import { createCliDesktopControls } from './cli-desktop-controls.js';
import { DesktopCliServer } from './cli-server.js';
import { ChromiumHttpTransport } from './chromium-http-transport.js';
import { ElectronSessionCredentialSource } from './electron-session-credentials.js';
import { ElectronSafeStorageCodec } from './electron-safe-storage-codec.js';
import {
  fetchSlideImage,
  writePresentationPdf,
  writeSlideFile,
} from './media-export.js';
import { WebProbeController } from './web-probe-controller.js';
import { webProbePage, analyzeInWorker } from './electron-web-probe.js';
import { NetworkLabController } from './network-lab-controller.js';
import { createNetworkRecorderForDesktop } from './network-recorder-factory.js';
import { isSourceModuleId, sourceModulePath } from './source-modules.js';

let assignmentAssets: AssignmentAssets | undefined;
let assignmentAnswerPending = false;
let runtime: BackendRuntime | undefined;
let mainWindow: BrowserWindow | undefined;
const toolContents = new Set<WebContents>();
let browserController: BrowserController | undefined;
let networkLabController: NetworkLabController | undefined;
let lessonCollector: BrowserLessonCollector | undefined;
let webProbeController: WebProbeController | undefined;
let cliServer: DesktopCliServer | undefined;
let serviceCleanupPromise: Promise<void> | undefined;
let quitAfterCleanup = false;
let keepScreenAwake = false;
let wakeLockId: number | null = null;
const activeNotifications = new Set<Notification>();

function recordNotificationLog(entry: Omit<NewAppLogEntry, 'scope'>): void {
  // Never let diagnostic storage interrupt a classroom event or OS request.
  void runtime?.dataStore
    .appendLog({ ...entry, scope: 'notification' })
    .catch(() => {});
}

if (electronSquirrelStartup) {
  app.quit();
}

configureStorageProfile();

let accounts: AccountManager;
const hasSingleInstanceLock =
  !electronSquirrelStartup && app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  // Keep the process lock global, including when switching profiles.
  try {
    accounts = new AccountManager(app.getPath('userData'), (path) =>
      shell.trashItem(path),
    );
    app.setPath('sessionData', accounts.directory);
  } catch (error) {
    reportStartupError(error);
    dialog.showErrorBox(
      '无法打开账号数据',
      `请检查 ${app.getPath('userData')} 中的 accounts.json 和账号目录权限。为避免使用错误的账号，应用将退出。`,
    );
    app.exit(1);
  }
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      if (app.isReady()) void createWindow().catch(reportStartupError);
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

function configureStorageProfile(): void {
  const portableMarker = join(dirname(app.getPath('exe')), 'portable.flag');
  if (process.argv.includes('--portable') || existsSync(portableMarker)) {
    app.setPath(
      'userData',
      join(dirname(app.getPath('exe')), 'ykt-helper-data'),
    );
  } else if (process.argv.includes('--debug-profile')) {
    app.setPath('userData', join(app.getPath('userData'), 'debug-profile'));
  }
}

function isTrustedRenderer(sender: WebContents, senderUrl: string): boolean {
  return (
    (sender === mainWindow?.webContents || toolContents.has(sender)) &&
    senderUrl === sender.getURL() &&
    senderUrl.startsWith('file:')
  );
}

async function manageAccounts(input: unknown): Promise<AccountState> {
  const previous = accounts.state.accounts;
  const state = await accounts.manage(input, assignmentAnswerPending);
  if (previous !== state.accounts) {
    if (state.restarting) {
      // Let IPC and the CLI send their response before shutting down.
      setImmediate(() => {
        app.relaunch();
        app.quit();
      });
    }
    for (const contents of [mainWindow?.webContents, ...toolContents]) {
      if (contents && !contents.isDestroyed())
        contents.send(IpcChannel.AccountsChanged, state);
    }
  }
  return state;
}

function registerIpc(): void {
  ipcMain.handle(IpcChannel.ManageAccounts, (event, input: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return manageAccounts(input);
  });
  ipcMain.handle(IpcChannel.GetRuntimeStatus, async (event) => {
    if (!isTrustedRenderer(event.sender, event.senderFrame?.url ?? '')) {
      throw new Error('IPC request rejected.');
    }
    return getRuntime().facade.getStatus();
  });
  ipcMain.handle(IpcChannel.GetSettings, async (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getRuntime().facade.getSettings();
  });
  ipcMain.handle(IpcChannel.UpdateSettings, async (event, patch: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Invalid settings.');
    }
    const settings = await getRuntime().facade.updateSettings(patch);
    keepScreenAwake = settings.keepScreenAwake;
    syncScreenWakeLock();
    return settings;
  });
  ipcMain.handle(IpcChannel.ResetSettings, async (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    const settings = await getRuntime().facade.resetSettings();
    keepScreenAwake = settings.keepScreenAwake;
    syncScreenWakeLock();
    return settings;
  });
  ipcMain.handle(IpcChannel.ListAiProfiles, async (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getRuntime().facade.listAiProfiles();
  });
  ipcMain.handle(IpcChannel.ConnectAiProfile, async (event, input: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    assertConnectAiProfileInput(input);
    return getRuntime().facade.connectAiProfile(input);
  });
  ipcMain.handle(IpcChannel.RefreshAiProfile, async (event, id: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (typeof id !== 'string') throw new Error('Invalid AI Profile id.');
    return getRuntime().facade.refreshAiProfile(id);
  });
  ipcMain.handle(
    IpcChannel.UpdateAiProfileSelection,
    async (event, input: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      assertUpdateAiProfileSelectionInput(input);
      return getRuntime().facade.updateAiProfileSelection(input);
    },
  );
  ipcMain.handle(IpcChannel.DeleteAiProfile, async (event, id: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (typeof id !== 'string') throw new Error('Invalid AI Profile id.');
    return getRuntime().facade.deleteAiProfile(id);
  });
  ipcMain.handle(IpcChannel.SelectAiProfile, async (event, id: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (typeof id !== 'string') throw new Error('Invalid AI Profile id.');
    return getRuntime().facade.selectAiProfile(id);
  });
  ipcMain.handle(IpcChannel.GetClassroomSimulation, async (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getRuntime().facade.getClassroomSimulation();
  });
  ipcMain.handle(
    IpcChannel.RunClassroomSimulation,
    async (event, action: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      assertClassroomSimulationAction(action);
      return getRuntime().facade.runClassroomSimulation(action);
    },
  );
  ipcMain.handle(
    IpcChannel.GenerateAnswerProposal,
    async (event, input: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      assertGenerateProposalInput(input);
      const requestedImageUrls = input.imageUrls ?? [];
      const imageUrls = requestedImageUrls.length
        ? await Promise.all(
            requestedImageUrls.map((url) => prepareAiImage(url)),
          )
        : input.captureCurrentPage === true
          ? [await getBrowserController().captureCurrentPage()]
          : [];
      return getRuntime().facade.generateAnswerProposal({
        ...(input.lessonId ? { lessonId: input.lessonId } : {}),
        ...(input.problemId === undefined
          ? {}
          : { problemId: input.problemId }),
        ...(input.contextId === undefined
          ? {}
          : { contextId: input.contextId }),
        imageUrls,
        ...(imageUrls.length
          ? {
              imageSource: requestedImageUrls.length
                ? (input.imageSource ?? 'slide')
                : 'browser-page',
            }
          : {}),
        ...(input.customPrompt === undefined
          ? {}
          : { customPrompt: input.customPrompt }),
        ...(input.sessionId === undefined
          ? {}
          : { sessionId: input.sessionId }),
        ...(input.automatic ? { automatic: true } : {}),
        ...(input.retry === undefined ? {} : { retry: input.retry }),
      });
    },
  );
  ipcMain.handle(IpcChannel.RecognizeSlide, async (event, input: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    assertRecognizeSlideInput(input);
    return getRuntime().facade.recognizeSlide({
      imageUrl: await prepareAiImage(input.imageUrl),
    });
  });
  ipcMain.handle(IpcChannel.TranslateText, async (event, input: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    assertTranslateTextInput(input);
    return getRuntime().facade.translateText(input);
  });
  ipcMain.handle(IpcChannel.GetUser, async (event, environment: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (!isBrowserEnvironment(environment)) {
      throw new Error('Invalid browser environment.');
    }
    return getRuntime().facade.getUser(environment);
  });
  ipcMain.handle(
    IpcChannel.RefreshUser,
    async (event, environment: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (!isBrowserEnvironment(environment)) {
        throw new Error('Invalid browser environment.');
      }
      return getRuntime().facade.refreshUser(environment);
    },
  );
  ipcMain.handle(IpcChannel.ListLogs, async (event, limit: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (limit !== undefined && typeof limit !== 'number') {
      throw new Error('Invalid log limit.');
    }
    return getRuntime().facade.listLogs(limit);
  });
  ipcMain.handle(
    IpcChannel.RefreshLessons,
    async (
      event,
      environment: unknown,
      inspectCurrentPage: unknown = false,
    ) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (!isBrowserEnvironment(environment)) {
        throw new Error('Invalid browser environment.');
      }
      if (typeof inspectCurrentPage !== 'boolean') {
        throw new Error('Invalid current page option.');
      }
      const page = inspectCurrentPage
        ? parseLessonPage(getBrowserController().getState().url)
        : null;
      return getRuntime().facade.refreshLessons(
        environment,
        page?.archived && page.environment === environment
          ? page.lessonId
          : undefined,
      );
    },
  );
  ipcMain.handle(
    IpcChannel.GetAssignmentDetail,
    async (
      event,
      environment: unknown,
      id: unknown,
      refresh: unknown = false,
    ) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (
        !isBrowserEnvironment(environment) ||
        typeof id !== 'string' ||
        !id ||
        id.length > 512 ||
        typeof refresh !== 'boolean'
      )
        throw new Error('Invalid assignment.');
      return getRuntime().facade.getAssignmentDetail(environment, id, refresh);
    },
  );
  ipcMain.handle(
    IpcChannel.GetAssignmentAsset,
    async (event, url: unknown, kind: unknown, force: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (
        typeof url !== 'string' ||
        url.length > 8192 ||
        (kind !== 'font' && kind !== 'image') ||
        typeof force !== 'boolean'
      )
        throw new Error('Invalid assignment resource.');
      if (!assignmentAssets) throw new Error('资源服务尚未就绪。');
      return assignmentAssets.get(url, kind, force);
    },
  );
  ipcMain.handle(
    IpcChannel.OpenAssignmentLink,
    async (event, value: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (typeof value !== 'string' || value.length > 8192)
        throw new Error('Invalid link.');
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password)
        throw new Error('仅支持 HTTPS 链接。');
      if (
        url.hostname === 'yuketang.cn' ||
        url.hostname.endsWith('.yuketang.cn')
      )
        await getBrowserController().navigate(url.href);
      else await shell.openExternal(url.href);
    },
  );
  ipcMain.handle(
    IpcChannel.OpenAssignmentAnswer,
    async (event, id: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (typeof id !== 'string' || !id || id.length > 512)
        throw new Error('Invalid assignment.');
      if (assignmentAnswerPending) throw new Error('请先关闭当前作答窗口。');
      assignmentAnswerPending = true;
      try {
        const detail = await getRuntime().facade.getAssignmentDetail(
          BrowserEnvironment.Pro,
          id,
          true,
        );
        await openAssignmentAnswerWindow(
          mainWindow!,
          getBrowserController().webContents.session,
          detail,
        );
        return await getRuntime().facade.getAssignmentDetail(
          BrowserEnvironment.Pro,
          id,
          true,
        );
      } finally {
        assignmentAnswerPending = false;
      }
    },
  );
  ipcMain.handle(
    IpcChannel.ListAssignments,
    async (event, environment: unknown, refresh: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (!isBrowserEnvironment(environment))
        throw new Error('Invalid browser environment.');
      if (refresh !== undefined && typeof refresh !== 'boolean')
        throw new Error('Invalid assignment refresh flag.');
      return getRuntime().facade.listAssignments(environment, refresh === true);
    },
  );
  ipcMain.handle(
    IpcChannel.ListCourseProgress,
    async (
      event,
      environment: unknown,
      rangeMonths: unknown,
      refresh: unknown,
    ) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (!isBrowserEnvironment(environment))
        throw new Error('Invalid browser environment.');
      if (!isCourseProgressRangeMonths(rangeMonths))
        throw new Error('Invalid course progress time range.');
      if (refresh !== undefined && typeof refresh !== 'boolean')
        throw new Error('Invalid course progress refresh flag.');
      return getRuntime().facade.listCourseProgress(
        environment,
        rangeMonths,
        refresh === true,
      );
    },
  );
  ipcMain.handle(IpcChannel.ListLessons, async (event, environment?: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (environment !== undefined && !isBrowserEnvironment(environment))
      throw new Error('Invalid browser environment.');
    return getRuntime().facade.listLessons(environment);
  });
  ipcMain.handle(
    IpcChannel.ConnectLesson,
    async (event, environment: unknown, lessonId: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (!isBrowserEnvironment(environment) || typeof lessonId !== 'string') {
        throw new Error('Invalid lesson connection request.');
      }
      const facade = getRuntime().facade;
      const connectedEnvironment = await facade.connectLesson(
        environment,
        lessonId,
      );
      const lesson = (await facade.listLessons()).find(
        (item) => item.id === lessonId,
      );
      await getBrowserController().openLesson(
        connectedEnvironment,
        lessonId,
        lesson?.status,
      );
    },
  );
  ipcMain.handle(
    IpcChannel.ListClassroomTimeline,
    (event, environment: unknown, lessonId: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (!isBrowserEnvironment(environment) || typeof lessonId !== 'string')
        throw new Error('Invalid classroom timeline request.');
      return getRuntime().facade.listClassroomTimeline(environment, lessonId);
    },
  );
  ipcMain.handle(IpcChannel.ListProblems, async (event, lessonId: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (typeof lessonId !== 'string') throw new Error('Invalid lesson id.');
    return getRuntime().facade.listProblems(lessonId);
  });
  ipcMain.handle(
    IpcChannel.ListPresentations,
    async (event, lessonId: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (typeof lessonId !== 'string') throw new Error('Invalid lesson id.');
      return getRuntime().facade.listPresentations(lessonId);
    },
  );
  ipcMain.handle(
    IpcChannel.GetLessonCollectionStatus,
    (event, lessonId: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (typeof lessonId !== 'string') throw new Error('Invalid lesson id.');
      return lessonCollector?.getCollectionStatus(lessonId) ?? null;
    },
  );
  ipcMain.handle(IpcChannel.ValidateAnswer, async (event, input: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    assertAnswerInput(input);
    return getRuntime().facade.validateAnswer(input);
  });
  ipcMain.handle(IpcChannel.SubmitAnswer, async (event, input: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    assertAnswerInput(input);
    if (input.allowOcrMappingMismatch && input.confirmedBy === 'agent')
      throw new Error('仅手工确认的答案可忽略接口选项范围。');
    return getRuntime().facade.submitAnswer(input);
  });

  ipcMain.handle(IpcChannel.TakePanelNavigation, (event, id: number) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getBrowserController().takePanelNavigation(event.sender, id);
  });
  ipcMain.handle(IpcChannel.ControlToolPanel, (event, action: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (!isToolPanelAction(action))
      throw new Error('Invalid tool panel action.');
    getBrowserController().controlToolPanel(action);
  });
  ipcMain.handle(IpcChannel.GetBrowserState, (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getBrowserController().getState();
  });
  ipcMain.handle(
    IpcChannel.SelectBrowserEnvironment,
    async (event, environment: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (!isBrowserEnvironment(environment)) {
        throw new Error('Invalid browser environment.');
      }
      await getBrowserController().selectEnvironment(environment);
      await getRuntime().facade.updateSettings({
        browserEnvironment: environment,
      });
    },
  );
  ipcMain.handle(IpcChannel.BrowserBack, (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    getBrowserController().back();
  });
  ipcMain.handle(IpcChannel.BrowserForward, (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    getBrowserController().forward();
  });
  ipcMain.handle(IpcChannel.BrowserReload, (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    getBrowserController().reload();
  });
  ipcMain.handle(IpcChannel.BrowserHome, async (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    await getBrowserController().home();
  });
  ipcMain.handle(IpcChannel.BrowserNavigate, async (event, url: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (typeof url !== 'string') throw new Error('Invalid browser URL.');
    await getBrowserController().navigate(url);
  });
  ipcMain.handle(IpcChannel.BrowserNewTab, async (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    await getBrowserController().newTab();
  });
  ipcMain.handle(IpcChannel.BrowserActivateTab, (event, tabId: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (typeof tabId !== 'string') throw new Error('Invalid browser tab.');
    getBrowserController().activateTab(tabId);
  });
  ipcMain.handle(IpcChannel.BrowserCloseTab, async (event, tabId: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (typeof tabId !== 'string') throw new Error('Invalid browser tab.');
    await getBrowserController().closeTab(tabId);
  });
  ipcMain.handle(
    IpcChannel.SetNetworkLabCollapsed,
    (event, collapsed: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (typeof collapsed !== 'boolean') {
        throw new Error('Invalid network lab state.');
      }
      getBrowserController().setNetworkLabCollapsed(collapsed);
    },
  );
  ipcMain.handle(
    IpcChannel.SetAssistantPanelCollapsed,
    (event, collapsed: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (typeof collapsed !== 'boolean') {
        throw new Error('Invalid assistant panel state.');
      }
      getBrowserController().setAssistantPanelCollapsed(collapsed);
    },
  );
  ipcMain.handle(IpcChannel.SetWebAreaBounds, (event, bounds: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (!isWebAreaBounds(bounds)) throw new Error('Invalid web area bounds.');
    getBrowserController().setWebAreaBounds(bounds);
  });
  ipcMain.handle(IpcChannel.GetWebProbeReport, (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getWebProbeController().snapshot();
  });
  ipcMain.handle(IpcChannel.ScanWebPage, (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getWebProbeController().scan();
  });
  ipcMain.handle(IpcChannel.AnalyzeWebAsset, (event, url: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getWebProbeController().analyzeAsset(url);
  });
  ipcMain.handle(IpcChannel.SearchWebSources, (event, query: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getWebProbeController().search(query);
  });
  ipcMain.handle(IpcChannel.ProbeWebGet, (event, request: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getWebProbeController().probe(request);
  });
  ipcMain.handle(IpcChannel.CancelWebProbe, (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    getWebProbeController().cancel();
  });
  ipcMain.handle(IpcChannel.ExportWebProbe, async (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (!mainWindow) throw new Error('Desktop window is not ready.');
    const report = getWebProbeController().snapshot();
    if (!report) throw new Error('请先分析当前页面');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出 Web 探测报告',
      defaultPath: `yuketang-web-probe-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, JSON.stringify(report, null, 2), 'utf8');
    return { filePath: result.filePath };
  });
  ipcMain.handle(IpcChannel.GetNetworkSnapshot, (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    return getNetworkLabController().getSnapshot();
  });
  ipcMain.handle(IpcChannel.SetNetworkPaused, (event, paused: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (typeof paused !== 'boolean') throw new Error('Invalid pause state.');
    getNetworkLabController().setPaused(paused);
  });
  ipcMain.handle(IpcChannel.SetDeepCapture, async (event, enabled: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (typeof enabled !== 'boolean') {
      throw new Error('Invalid deep capture state.');
    }
    await getNetworkLabController().setDeepCapture(enabled);
  });
  ipcMain.handle(IpcChannel.ClearNetworkEntries, (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    getNetworkLabController().clear();
  });
  ipcMain.handle(IpcChannel.ExportNetworkFixture, async (event) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (!mainWindow) throw new Error('Desktop window is not ready.');
    const development =
      getNetworkLabController().recorder.captureProfile.mode === 'development';

    const result = await dialog.showSaveDialog(mainWindow, {
      title: development
        ? '导出开发网络 Fixture（未脱敏）'
        : '导出脱敏网络 Fixture',
      defaultPath: `yuketang-network${development ? '-raw' : ''}-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;

    await writeFile(
      result.filePath,
      JSON.stringify(getNetworkLabController().getFixture(), null, 2),
      'utf8',
    );
    return { filePath: result.filePath };
  });
  ipcMain.handle(
    IpcChannel.ExportPresentationPdf,
    async (event, lessonId: unknown, presentationId: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (typeof lessonId !== 'string' || typeof presentationId !== 'string') {
        throw new Error('Invalid presentation export request.');
      }
      const presentations =
        await getRuntime().facade.listPresentations(lessonId);
      const presentation = presentations.find(
        (item) => item.id === presentationId,
      );
      if (!presentation) throw new Error('Presentation was not found.');
      const result = await dialog.showSaveDialog(mainWindow!, {
        title: '导出课件 PDF',
        defaultPath: `${safeFileName(presentation.title || '雨课堂课件')}.pdf`,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (result.canceled || !result.filePath) return null;
      return writePresentationPdf(presentation, result.filePath);
    },
  );
  ipcMain.handle(
    IpcChannel.DownloadSlide,
    async (event, imageUrl: unknown, suggestedName: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (
        typeof imageUrl !== 'string' ||
        typeof suggestedName !== 'string' ||
        !isHttpsUrl(imageUrl)
      ) {
        throw new Error('Invalid slide download request.');
      }
      const image = await fetchSlideImage(
        getBrowserController().webContents.session,
        imageUrl,
      );
      const result = await dialog.showSaveDialog(mainWindow!, {
        title: '下载当前课件页',
        defaultPath: `${safeFileName(suggestedName || '课件页')}${image.extension}`,
        filters: [{ name: '图片', extensions: [image.extension.slice(1)] }],
      });
      if (result.canceled || !result.filePath) return null;
      const written = await writeSlideFile(image, result.filePath);
      return { filePath: written.filePath };
    },
  );
  ipcMain.handle(
    IpcChannel.ShowNotification,
    async (event, title: unknown, body: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (typeof title !== 'string' || typeof body !== 'string') {
        throw new Error('Invalid notification.');
      }
      if (!Notification.isSupported()) {
        recordNotificationLog({
          level: 'warn',
          message: '当前系统不支持系统通知。',
        });
        throw new Error('当前系统不支持系统通知');
      }
      const notification = new Notification({
        title: title.slice(0, 80),
        body: body.slice(0, 500),
      });
      activeNotifications.add(notification);
      notification.once('show', () =>
        recordNotificationLog({
          level: 'info',
          message: '系统通知触发 show 事件。',
        }),
      );
      notification.once('failed', (_event, error) => {
        activeNotifications.delete(notification);
        recordNotificationLog({
          level: 'error',
          message: '系统通知发送失败。',
          details: { error },
        });
      });
      notification.once('close', () =>
        activeNotifications.delete(notification),
      );
      try {
        notification.show();
        recordNotificationLog({ level: 'info', message: '已请求系统通知。' });
      } catch (error) {
        activeNotifications.delete(notification);
        recordNotificationLog({
          level: 'error',
          message: '系统通知调用失败。',
          details: { error: String(error) },
        });
        throw error;
      }
    },
  );
  ipcMain.handle(
    IpcChannel.ReportNoticeDelivery,
    async (event, input: unknown) => {
      assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
      if (typeof input !== 'object' || input === null)
        throw new Error('Invalid notification report.');
      const report = input as NoticeDeliveryReport;
      if (
        !['popup', 'sound', 'native'].includes(report.channel) ||
        !['requested', 'succeeded', 'failed'].includes(report.outcome) ||
        [report.kind, report.lessonId, report.dedupeKey].some(
          (value) => typeof value !== 'string' || value.length > 250,
        ) ||
        (report.error !== undefined &&
          (typeof report.error !== 'string' || report.error.length > 500))
      )
        throw new Error('Invalid notification report.');
      await getRuntime().dataStore.appendLog({
        scope: 'notification',
        level: report.outcome === 'failed' ? 'warn' : 'info',
        message: '课堂提醒渠道状态。',
        details: {
          lessonId: report.lessonId,
          kind: report.kind,
          dedupeKey: report.dedupeKey,
          channel: report.channel,
          outcome: report.outcome,
          ...(report.error ? { error: report.error } : {}),
        },
      });
    },
  );
  ipcMain.handle(IpcChannel.OpenSourceModule, async (event, id: unknown) => {
    assertTrustedIpc(event.sender, event.senderFrame?.url ?? '');
    if (!isSourceModuleId(id)) throw new Error('Invalid source module.');
    const error = await shell.openPath(sourceModulePath(id));
    if (error) throw new Error(error);
  });
}

function assertTrustedIpc(sender: WebContents, senderUrl: string): void {
  if (!isTrustedRenderer(sender, senderUrl)) {
    throw new Error('IPC request rejected.');
  }
}

function assertAnswerInput(value: unknown): asserts value is AnswerInput {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Invalid answer input.');
  }
  const input = value as Record<string, unknown>;
  const answer = input.answer;
  const validAnswer =
    typeof answer === 'string' ||
    (Array.isArray(answer) &&
      answer.every((item) => typeof item === 'string')) ||
    (typeof answer === 'object' &&
      answer !== null &&
      typeof (answer as Record<string, unknown>).content === 'string' &&
      Array.isArray((answer as Record<string, unknown>).pics) &&
      ((answer as Record<string, unknown>).pics as unknown[]).every(
        (item) => typeof item === 'string',
      ));
  if (
    typeof input.problemId !== 'string' ||
    !validAnswer ||
    (input.forceRetry !== undefined && typeof input.forceRetry !== 'boolean') ||
    (input.allowOcrMappingMismatch !== undefined &&
      typeof input.allowOcrMappingMismatch !== 'boolean') ||
    (input.proposalId !== undefined && typeof input.proposalId !== 'string') ||
    (input.confirmedBy !== undefined &&
      input.confirmedBy !== 'user' &&
      input.confirmedBy !== 'agent') ||
    (input.confirmedBy !== undefined && input.proposalId === undefined)
  ) {
    throw new Error('Invalid answer input.');
  }
}

function assertConnectAiProfileInput(
  value: unknown,
): asserts value is ConnectAiProfileInput {
  if (
    !isRecord(value) ||
    typeof value.baseUrl !== 'string' ||
    typeof value.apiKey !== 'string' ||
    (value.providerId !== undefined && typeof value.providerId !== 'string')
  ) {
    throw new Error('Invalid AI connection.');
  }
}

function assertUpdateAiProfileSelectionInput(
  value: unknown,
): asserts value is UpdateAiProfileSelectionInput {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.model !== 'string' ||
    typeof value.visionModel !== 'string' ||
    typeof value.ocrModel !== 'string' ||
    typeof value.translationModel !== 'string' ||
    (value.temperature !== null && typeof value.temperature !== 'number')
  ) {
    throw new Error('Invalid AI model selection.');
  }
}

function assertClassroomSimulationAction(
  value: unknown,
): asserts value is ClassroomSimulationAction {
  if (
    ![
      'reset',
      'show-slide',
      'publish-courseware',
      'publish-problem-object',
      'publish-problem-scalar',
      'finish-lesson',
    ].includes(value as ClassroomSimulationAction)
  ) {
    throw new Error('Invalid classroom simulation action.');
  }
}

function assertGenerateProposalInput(
  value: unknown,
): asserts value is GenerateAnswerProposalInput {
  if (
    !isRecord(value) ||
    (value.lessonId !== undefined &&
      (typeof value.lessonId !== 'string' || !value.lessonId.trim())) ||
    (value.problemId !== undefined && typeof value.problemId !== 'string') ||
    (value.contextId !== undefined && typeof value.contextId !== 'string') ||
    (typeof value.problemId !== 'string' &&
      typeof value.contextId !== 'string') ||
    (value.customPrompt !== undefined &&
      typeof value.customPrompt !== 'string') ||
    (value.sessionId !== undefined && typeof value.sessionId !== 'string') ||
    (value.automatic !== undefined && typeof value.automatic !== 'boolean') ||
    (value.retry !== undefined && typeof value.retry !== 'boolean') ||
    (value.imageUrls !== undefined &&
      (!Array.isArray(value.imageUrls) ||
        !value.imageUrls.every((url) => typeof url === 'string'))) ||
    (value.imageSource !== undefined &&
      value.imageSource !== 'slide' &&
      value.imageSource !== 'browser-page') ||
    (value.captureCurrentPage !== undefined &&
      typeof value.captureCurrentPage !== 'boolean')
  ) {
    throw new Error('Invalid AI proposal request.');
  }
}

function assertRecognizeSlideInput(
  value: unknown,
): asserts value is RecognizeSlideInput {
  if (!isRecord(value) || typeof value.imageUrl !== 'string') {
    throw new Error('Invalid OCR request.');
  }
}

function assertTranslateTextInput(
  value: unknown,
): asserts value is TranslateTextInput {
  if (
    !isRecord(value) ||
    typeof value.text !== 'string' ||
    typeof value.targetLanguage !== 'string'
  ) {
    throw new Error('Invalid translation request.');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

async function prepareAiImage(
  value: string,
  signal?: AbortSignal,
): Promise<string> {
  if (value.startsWith('data:image/')) return value;
  if (!isHttpsUrl(value)) throw new Error('课件图片必须使用 HTTPS。');
  let response: Response;
  try {
    response = await getBrowserController().webContents.session.fetch(value, {
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(20_000)])
        : AbortSignal.timeout(20_000),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error('课件图片读取超时，请重新请求。');
    }
    throw error;
  }
  if (!response.ok)
    throw new Error(`课件图片读取失败：HTTP ${response.status}`);
  const contentType = (response.headers.get('content-type') ?? 'image/jpeg')
    .split(';')[0]!
    .trim();
  if (!contentType.startsWith('image/')) throw new Error('课件资源不是图片。');
  const body = Buffer.from(await response.arrayBuffer());
  if (body.byteLength > 16 * 1024 * 1024)
    throw new Error('课件图片超过 16MB。');
  return `data:${contentType};base64,${body.toString('base64')}`;
}

function getBrowserController(): BrowserController {
  if (!browserController) throw new Error('Browser is not ready.');
  return browserController;
}

function getRuntime(): BackendRuntime {
  if (!runtime) throw new Error('Backend is not ready.');
  return runtime;
}

function getWebProbeController(): WebProbeController {
  if (!webProbeController) throw new Error('Web probe is not ready.');
  return webProbeController;
}

function getNetworkLabController(): NetworkLabController {
  if (!networkLabController) throw new Error('Network lab is not ready.');
  return networkLabController;
}

function syncScreenWakeLock(): void {
  const active = keepScreenAwake ? browserController?.getState() : undefined;
  const shouldPreventSleep =
    keepScreenAwake && Boolean(active && isClassroomUrl(active.url));
  if (shouldPreventSleep && wakeLockId === null) {
    wakeLockId = powerSaveBlocker.start('prevent-display-sleep');
  } else if (!shouldPreventSleep && wakeLockId !== null) {
    if (powerSaveBlocker.isStarted(wakeLockId))
      powerSaveBlocker.stop(wakeLockId);
    wakeLockId = null;
  }
}

function safeFileName(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '-').trim() || '雨课堂课件';
}

async function createWindow(): Promise<void> {
  if (serviceCleanupPromise) {
    await serviceCleanupPromise;
    serviceCleanupPromise = undefined;
  }
  const available = screen.getPrimaryDisplay().workAreaSize;
  const window = new BrowserWindow({
    show: false,
    width: Math.min(1180, available.width),
    height: Math.min(800, available.height),
    minWidth: Math.min(480, available.width),
    minHeight: Math.min(400, available.height),
    title: '雨课堂助手',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // Notification audio belongs to the trusted shell, not the embedded site.
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  mainWindow = window;
  const publish = (channel: string, value: unknown): void => {
    for (const contents of [window.webContents, ...toolContents]) {
      if (!contents.isDestroyed()) contents.send(channel, value);
    }
  };

  const nextBrowserController = new BrowserController(window, (state) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      publish(IpcChannel.BrowserStateChanged, state);
    }
    syncScreenWakeLock();
  });
  browserController = nextBrowserController;
  let launcherReady: Promise<void> = Promise.resolve();
  const panels = new ToolPanelsController(
    window,
    (id) => {
      const view = new WebContentsView({
        webPreferences: {
          preload: join(__dirname, '../preload/index.cjs'),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          backgroundThrottling: id !== 'tools',
          autoplayPolicy: 'no-user-gesture-required',
        },
      });
      view.setBackgroundColor('#00000000');
      const contents = view.webContents;
      contents.on('will-navigate', (event) => event.preventDefault());
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      toolContents.add(contents);
      contents.once('destroyed', () => toolContents.delete(contents));
      contents.on('render-process-gone', () => panels.failed(id));
      const ready = contents
        .loadFile(join(__dirname, '../renderer/index.html'), {
          hash: id === 'tools' ? 'tools' : `panel=${id}`,
        })
        .catch(() => panels.failed(id));
      if (id === 'tools') launcherReady = ready;
      return view;
    },
    () => nextBrowserController.refreshLayout(),
  );
  nextBrowserController.attachToolPanels(panels);
  const browserLessonCollector = new BrowserLessonCollector();
  lessonCollector = browserLessonCollector;
  browserLessonCollector.onCollectionStatusChanged((status) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      publish(IpcChannel.LessonCollectionStatusChanged, status);
    }
  });
  const networkRecorder = await createNetworkRecorderForDesktop({
    argv: process.argv,
    isPackaged: app.isPackaged,
    moduleDirectory: __dirname,
  });
  const nextNetworkLabController = new NetworkLabController(
    nextBrowserController.webContents,
    (entry) => {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        publish(IpcChannel.NetworkEntryAdded, entry);
      }
    },
    (state) => {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        publish(IpcChannel.NetworkCaptureStateChanged, state);
      }
    },
    browserLessonCollector,
    networkRecorder,
  );
  nextBrowserController.onWebContentsCreated((contents) => {
    nextNetworkLabController.attach(contents);
  });
  networkLabController = nextNetworkLabController;
  const nextWebProbeController = new WebProbeController(
    () => webProbePage(nextBrowserController.webContents),
    () => nextNetworkLabController.recorder.entries,
    analyzeInWorker,
  );
  webProbeController = nextWebProbeController;
  const windowResources: { cliServer?: DesktopCliServer } = {};
  let disposed = false;
  window.on('close', () => {
    if (disposed) return;
    disposed = true;
    nextWebProbeController.cancel();
    if (lessonCollector === browserLessonCollector) lessonCollector = undefined;
    if (webProbeController === nextWebProbeController)
      webProbeController = undefined;
    nextNetworkLabController.destroy();
    nextBrowserController.destroy();
    void cleanupServices();
    keepScreenAwake = false;
    syncScreenWakeLock();
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = undefined;
    if (browserController === nextBrowserController) {
      browserController = undefined;
    }
    if (networkLabController === nextNetworkLabController) {
      networkLabController = undefined;
    }
    if (cliServer === windowResources.cliServer) cliServer = undefined;
    runtime = undefined;
  });

  const storageDirectory = join(accounts.directory, 'storage');
  const dataStore = new SqliteAppDataStore(
    join(storageDirectory, 'yuketang.sqlite'),
  );
  const settings = await dataStore.getSettings();
  keepScreenAwake = settings.keepScreenAwake;
  if (window.isDestroyed()) {
    dataStore.close();
    return;
  }
  const resourceCache = await DiskResourceCache.open({
    directory: join(storageDirectory, 'resource-cache'),
    maxBytes: settings.cacheMaxBytes,
  });
  if (window.isDestroyed()) {
    resourceCache.close();
    dataStore.close();
    return;
  }
  const secretStore = new FileSecretStore(
    join(storageDirectory, 'credentials.json'),
    new ElectronSafeStorageCodec(),
    {
      onRecovery: async (source) => {
        await dataStore.appendLog({
          level: 'warn',
          scope: 'credentials',
          message:
            source === 'backup'
              ? '凭据文件损坏，已从加密备份恢复。'
              : '凭据文件为空且无备份，已修复存储；AI API Key 需要重新配置。',
          details: { source },
        });
      },
    },
  );
  const nextRuntime = createBackendRuntime({
    prepareOcrImage: (url, signal) => prepareAiImage(url, signal),
    dataStore,
    resourceCache,
    secretStore,
    activeClient: new YuketangActiveClient({
      credentials: new ElectronSessionCredentialSource(
        () => nextBrowserController.webContents,
        secretStore,
      ),
      transport: new ChromiumHttpTransport(
        nextBrowserController.webContents.session,
      ),
      recorder: nextNetworkLabController.recorder,
      browserCollector: browserLessonCollector,
    }),
    onClassroomNotice: (notice) => {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        publish(IpcChannel.ClassroomNotice, notice);
        recordNotificationLog({
          level: 'info',
          message: '课堂提醒已转发到界面。',
          details: {
            kind: notice.kind,
            lessonId: notice.lessonId,
            dedupeKey: notice.dedupeKey,
          },
        });
      }
    },
  });
  assignmentAssets = new AssignmentAssets(
    (url, init) => nextBrowserController.webContents.session.fetch(url, init),
    resourceCache,
    async () => {
      const cookies =
        await nextBrowserController.webContents.session.cookies.get({
          url: 'https://pro.yuketang.cn/',
        });
      return (
        'pro:' +
        cookies
          .filter((c) =>
            ['sessionid', 'user_id', 'university_id', 'uv_id'].includes(c.name),
          )
          .map((c) => `${c.name}=${c.value}`)
          .sort()
          .join(';')
      );
    },
  );
  runtime = nextRuntime;
  await nextRuntime.start();
  windowResources.cliServer = new DesktopCliServer(
    createDesktopCliHandler({
      manageAccounts,
      facade: nextRuntime.facade,
      openLesson: (environment, lessonId, status) =>
        nextBrowserController.openLesson(environment, lessonId, status),
      prepareImage: prepareAiImage,
      desktop: createCliDesktopControls({
        browser: nextBrowserController,
        networkLab: nextNetworkLabController,
        facade: nextRuntime.facade,
      }),
    }),
  );
  cliServer = windowResources.cliServer;
  await windowResources.cliServer.start();
  if (window.isDestroyed()) return;
  let initialEnvironment = isBrowserEnvironment(settings.browserEnvironment)
    ? settings.browserEnvironment
    : undefined;
  if (!initialEnvironment) {
    const users = await Promise.all(
      BrowserTargets.map(({ id }) => dataStore.getUser(id)),
    );
    const recentUser = users
      .filter((user) => user !== null)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    initialEnvironment = recentUser?.environment ?? BrowserEnvironment.Standard;
    await dataStore.updateSettings({ browserEnvironment: initialEnvironment });
  }
  const browserStart = nextBrowserController.start(initialEnvironment);
  try {
    await window.loadFile(join(__dirname, '../renderer/index.html'));
    panels.prepare();
    await launcherReady;
  } catch (error: unknown) {
    if (window.isDestroyed()) return;
    throw error;
  }
  if (window.isDestroyed()) return;
  await nextNetworkLabController.start();
  if (window.isDestroyed()) return;
  window.show();
  nextBrowserController.refreshLayout();
  await browserStart;
}

if (hasSingleInstanceLock) {
  void app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null);
      registerIpc();
      await createWindow();

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          void createWindow().catch(reportStartupError);
        }
      });
    })
    .catch((error: unknown) => {
      reportStartupError(error);
      app.quit();
    });
}

function reportStartupError(error: unknown): void {
  console.error(
    '[ykt-helper] Desktop startup failed:',
    error instanceof Error ? (error.stack ?? error.message) : error,
  );
}

function cleanupServices(): Promise<void> {
  if (serviceCleanupPromise) return serviceCleanupPromise;
  const activeCliServer = cliServer;
  const activeRuntime = runtime;
  serviceCleanupPromise = Promise.allSettled([
    activeCliServer?.close() ?? Promise.resolve(),
    activeRuntime?.stop() ?? Promise.resolve(),
  ]).then(() => undefined);
  return serviceCleanupPromise;
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (quitAfterCleanup) return;
  event.preventDefault();
  void cleanupServices().finally(() => {
    quitAfterCleanup = true;
    app.quit();
  });
});
