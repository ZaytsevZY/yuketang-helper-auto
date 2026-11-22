import type { WebContents } from 'electron';
import {
  isClassroomReportResponse,
  isProblemSubmissionResponse,
  type BrowserLessonCollector,
  type NetworkRecorder,
} from '@ykt/routing';

import { environmentForUrl, isAllowedYuketangUrl } from './browser-policy.js';

const LESSON_RESPONSE_LIMIT_BYTES = 16 * 1024 * 1024;
const LESSON_BUFFER_LIMIT_BYTES = 64 * 1024 * 1024;

interface RequestMetadata {
  method: string;
  url: string;
  resourceType: string;
  requestHeaders: Readonly<Record<string, string>>;
  startedAt: number;
}

interface CdpRequestMetadata {
  method: string;
  url: string;
  body: string | null;
  headers: Readonly<Record<string, string>>;
}

interface CdpResponseMetadata {
  url: string;
  status: number;
  mimeType: string;
  resourceType: string;
  headers: Readonly<Record<string, string>>;
}

interface CdpMessage {
  requestId?: string;
  type?: string;
  encodedDataLength?: number;
  dataLength?: number;
  errorText?: string;
  request?: {
    method?: string;
    url?: string;
    postData?: string;
    headers?: Readonly<Record<string, unknown>>;
  };
  response?: {
    url?: string;
    status?: number;
    mimeType?: string;
    headers?: Readonly<Record<string, unknown>>;
    opcode?: number;
    payloadData?: string;
  };
  url?: string;
  errorMessage?: string;
}

export class ElectronNetworkObserver {
  readonly #requests = new Map<number, RequestMetadata>();
  readonly #cdpRequests = new Map<string, CdpRequestMetadata>();
  readonly #cdpResponses = new Map<string, CdpResponseMetadata>();
  readonly #receivedBytes = new Map<string, number>();
  readonly #webSockets = new Map<string, string>();
  #deepCapture = false;
  #deepCaptureError: string | null = null;
  #manualDetach = false;

  constructor(
    private readonly contents: WebContents,
    private readonly recorder: NetworkRecorder,
    private readonly onDeepStateChanged: () => void,
    private readonly lessonCollector?: BrowserLessonCollector,
    private readonly captureSessionRequests = true,
  ) {}

  get deepCapture(): boolean {
    return this.#deepCapture;
  }

  get deepCaptureError(): string | null {
    return this.#deepCaptureError;
  }

  async start(): Promise<void> {
    if (this.contents.isDestroyed()) return;
    if (this.captureSessionRequests) {
      const webRequest = this.contents.session.webRequest;
      const filter = { urls: ['<all_urls>'] };

      webRequest.onBeforeSendHeaders(filter, (details, callback) => {
        this.#requests.set(details.id, {
          method: details.method,
          url: details.url,
          resourceType: details.resourceType,
          requestHeaders: flattenHeaders(details.requestHeaders),
          startedAt: Date.now(),
        });
        callback({});
      });

      webRequest.onCompleted(filter, (details) => {
        const request = this.#requests.get(details.id);
        this.#requests.delete(details.id);
        this.recorder.addHttp({
          source: 'browser',
          phase: 'complete',
          requestId: String(details.id),
          method: request?.method ?? details.method,
          url: request?.url ?? details.url,
          resourceType: request?.resourceType ?? details.resourceType,
          statusCode: details.statusCode,
          durationMs: request
            ? Math.max(0, Date.now() - request.startedAt)
            : null,
          requestHeaders: request?.requestHeaders ?? {},
          responseHeaders: flattenHeaders(details.responseHeaders),
          body: null,
          error: null,
        });
      });

      webRequest.onErrorOccurred(filter, (details) => {
        const request = this.#requests.get(details.id);
        this.#requests.delete(details.id);
        this.recorder.addHttp({
          source: 'browser',
          phase: 'complete',
          requestId: String(details.id),
          method: request?.method ?? details.method,
          url: request?.url ?? details.url,
          resourceType: request?.resourceType ?? details.resourceType,
          statusCode: null,
          durationMs: request
            ? Math.max(0, Date.now() - request.startedAt)
            : null,
          requestHeaders: request?.requestHeaders ?? {},
          responseHeaders: {},
          body: null,
          error: details.error,
        });
      });
    }

    this.contents.debugger.on('message', (_event, method, params) => {
      void this.handleDebuggerMessage(method, params as CdpMessage);
    });
    this.contents.debugger.on('detach', (_event, reason) => {
      this.#deepCapture = false;
      if (!this.#manualDetach) {
        this.#deepCaptureError = `深度捕获已断开：${reason}`;
      }
      this.#manualDetach = false;
      this.onDeepStateChanged();
    });
    await this.ensureDebuggerAttached();
  }

  async setDeepCapture(enabled: boolean): Promise<void> {
    if (this.contents.isDestroyed()) return;
    if (enabled === this.#deepCapture) return;

    if (!enabled) {
      this.#deepCapture = false;
      this.onDeepStateChanged();
      return;
    }

    if (await this.ensureDebuggerAttached()) {
      this.#deepCapture = true;
    }
    this.onDeepStateChanged();
  }

  destroy(): void {
    if (this.captureSessionRequests && !this.contents.isDestroyed()) {
      const webRequest = this.contents.session.webRequest;
      webRequest.onBeforeSendHeaders(null);
      webRequest.onCompleted(null);
      webRequest.onErrorOccurred(null);
    }
    if (this.contents.isDestroyed()) return;
    if (this.contents.debugger.isAttached()) {
      this.#manualDetach = true;
      this.contents.debugger.detach();
    }
  }

  private async handleDebuggerMessage(
    method: string,
    params: CdpMessage,
  ): Promise<void> {
    const requestId = params.requestId;
    if (!requestId) return;

    if (method === 'Network.requestWillBeSent') {
      this.#receivedBytes.set(requestId, 0);
      this.#cdpRequests.set(requestId, {
        method: params.request?.method ?? 'GET',
        url: params.request?.url ?? '',
        body: params.request?.postData ?? null,
        headers: flattenUnknownHeaders(params.request?.headers),
      });
      this.lessonCollector?.observeCollectionRequest({
        url: params.request?.url ?? '',
        phase: 'requesting',
      });
      return;
    }

    if (method === 'Network.dataReceived') {
      const receivedBytes =
        (this.#receivedBytes.get(requestId) ?? 0) + (params.dataLength ?? 0);
      this.#receivedBytes.set(requestId, receivedBytes);
      const response = this.#cdpResponses.get(requestId);
      if (!response || (response.status >= 200 && response.status < 300))
        this.lessonCollector?.observeCollectionRequest({
          url:
            this.#cdpResponses.get(requestId)?.url ??
            this.#cdpRequests.get(requestId)?.url ??
            '',
          phase: 'receiving',
          receivedBytes,
        });
      return;
    }

    if (method === 'Network.loadingFailed') {
      this.lessonCollector?.observeCollectionRequest({
        url:
          this.#cdpResponses.get(requestId)?.url ??
          this.#cdpRequests.get(requestId)?.url ??
          '',
        phase: 'network-error',
        detail: params.errorText ?? '课件请求中断',
      });
      this.#cdpRequests.delete(requestId);
      this.#cdpResponses.delete(requestId);
      this.#receivedBytes.delete(requestId);
      return;
    }

    if (method === 'Network.responseReceived') {
      const response = params.response;
      if (!response) return;
      const metadata = {
        url: response.url ?? this.#cdpRequests.get(requestId)?.url ?? '',
        status: response.status ?? 0,
        mimeType: response.mimeType ?? '',
        resourceType: params.type ?? 'Other',
        headers: flattenUnknownHeaders(response.headers),
      };
      this.#cdpResponses.set(requestId, metadata);
      this.lessonCollector?.observeCollectionRequest({
        url: metadata.url,
        phase:
          metadata.status >= 200 && metadata.status < 300
            ? 'receiving'
            : 'network-error',
        detail:
          metadata.status >= 200 && metadata.status < 300
            ? ''
            : `HTTP ${metadata.status}`,
      });
      if (
        this.lessonCollector &&
        metadata.status >= 200 &&
        metadata.status < 300 &&
        (metadata.resourceType === 'Image' ||
          isClassroomReportUrl(metadata.url))
      ) {
        await this.lessonCollector.observeHttp({
          url: metadata.url,
          statusCode: metadata.status,
          body: '',
          contextId: String(this.contents.id),
          resourceType: metadata.resourceType,
        });
      }
      return;
    }

    if (method === 'Network.loadingFinished') {
      await this.captureResponseBody(requestId, params.encodedDataLength ?? 0);
      this.#cdpRequests.delete(requestId);
      this.#cdpResponses.delete(requestId);
      this.#receivedBytes.delete(requestId);
      return;
    }

    if (method === 'Network.webSocketCreated') {
      const url = params.url ?? '';
      this.#webSockets.set(requestId, url);
      if (this.#deepCapture) {
        this.recorder.addWebSocket({
          source: 'browser',
          requestId,
          url,
          direction: 'opened',
          opcode: null,
          payload: null,
          error: null,
        });
      }
      return;
    }

    if (
      method === 'Network.webSocketFrameSent' ||
      method === 'Network.webSocketFrameReceived'
    ) {
      const direction =
        method === 'Network.webSocketFrameSent' ? 'sent' : 'received';
      const payload = params.response?.payloadData ?? null;
      await this.lessonCollector?.observeWebSocket({
        requestId,
        direction,
        payload,
      });
      if (this.#deepCapture) {
        this.recorder.addWebSocket({
          source: 'browser',
          requestId,
          url: this.#webSockets.get(requestId) ?? '',
          direction,
          opcode: params.response?.opcode ?? null,
          payload,
          error: null,
        });
      }
      return;
    }

    if (method === 'Network.webSocketFrameError') {
      this.recorder.addWebSocket({
        source: 'browser',
        requestId,
        url: this.#webSockets.get(requestId) ?? '',
        direction: 'error',
        opcode: null,
        payload: null,
        error: params.errorMessage ?? 'WebSocket frame error',
      });
      return;
    }

    if (method === 'Network.webSocketClosed') {
      await this.lessonCollector?.observeWebSocket({
        requestId,
        direction: 'closed',
        payload: null,
      });
      if (this.#deepCapture) {
        this.recorder.addWebSocket({
          source: 'browser',
          requestId,
          url: this.#webSockets.get(requestId) ?? '',
          direction: 'closed',
          opcode: null,
          payload: null,
          error: null,
        });
      }
      this.#webSockets.delete(requestId);
    }
  }

  private async captureResponseBody(
    requestId: string,
    encodedDataLength: number,
  ): Promise<void> {
    const response = this.#cdpResponses.get(requestId);
    if (!response) return;
    const successful = response.status >= 200 && response.status < 300;
    const profile = this.recorder.captureProfile;
    const isPresentation =
      isPresentationResponseUrl(response.url) ||
      isClassroomReportUrl(response.url);
    const neededByLessonCollector =
      this.lessonCollector !== undefined &&
      (isPresentation || isProblemSubmissionResponseUrl(response.url));
    if (!this.#deepCapture && !neededByLessonCollector) return;

    const resourceLimit =
      successful &&
      this.lessonCollector &&
      isPresentation &&
      isAllowedYuketangUrl(response.url) &&
      environmentForUrl(response.url)
        ? Math.max(
            profile.resourceBufferLimitBytes,
            LESSON_RESPONSE_LIMIT_BYTES,
          )
        : profile.resourceBufferLimitBytes;
    const exceedsLimit = (bytes: number): boolean => {
      if (bytes <= resourceLimit) return false;
      if (successful)
        this.lessonCollector?.observeCollectionRequest({
          url: response.url,
          phase: 'format-error',
          detail: `课件响应超过 ${resourceLimit / (1024 * 1024)} MiB 的读取上限`,
        });
      return true;
    };
    if (!isCapturableResponse(response, profile.captureBinaryBodies)) {
      if (successful)
        this.lessonCollector?.observeCollectionRequest({
          url: response.url,
          phase: 'format-error',
          detail: '课件响应不是可读取的文本',
        });
      return;
    }
    if (
      exceedsLimit(
        Math.max(encodedDataLength, this.#receivedBytes.get(requestId) ?? 0),
      )
    )
      return;

    try {
      const result = (await this.contents.debugger.sendCommand(
        'Network.getResponseBody',
        { requestId },
      )) as { body?: string; base64Encoded?: boolean };
      if (result.body === undefined) {
        if (successful)
          this.lessonCollector?.observeCollectionRequest({
            url: response.url,
            phase: 'format-error',
            detail: '无法读取课件文本响应',
          });
        return;
      }
      const bodyBytes = result.base64Encoded
        ? Buffer.byteLength(result.body, 'base64')
        : Buffer.byteLength(result.body);
      if (exceedsLimit(bodyBytes)) return;
      if (successful && result.base64Encoded)
        this.lessonCollector?.observeCollectionRequest({
          url: response.url,
          phase: 'format-error',
          detail: '课件响应不是文本格式',
        });

      const request = this.#cdpRequests.get(requestId);
      if (!result.base64Encoded) {
        await this.lessonCollector?.observeHttp({
          url: response.url,
          statusCode: response.status,
          body: result.body,
          ...(request
            ? { method: request.method, requestBody: request.body }
            : {}),
          contextId: String(this.contents.id),
          resourceType: response.resourceType,
        });
      }
      if (this.#deepCapture) {
        this.recorder.addHttp({
          source: 'browser',
          phase: 'body',
          requestId,
          method: request?.method ?? 'GET',
          url: response.url,
          resourceType: response.resourceType,
          statusCode: response.status,
          durationMs: null,
          requestHeaders: request?.headers ?? {},
          requestBody: request?.body ?? null,
          responseHeaders: response.headers,
          body:
            bodyBytes <= profile.responseBodyLimitBytes ? result.body : null,
          bodyEncoding: result.base64Encoded ? 'base64' : 'utf8',
          error:
            bodyBytes <= profile.responseBodyLimitBytes
              ? null
              : `Response body exceeds the ${profile.responseBodyLimitBytes} byte capture limit.`,
        });
      }
    } catch (error: unknown) {
      if (successful)
        this.lessonCollector?.observeCollectionRequest({
          url: response.url,
          phase: 'network-error',
          detail: '课件响应读取失败，请刷新课堂重试',
        });
      if (!this.#deepCapture) return;
      const request = this.#cdpRequests.get(requestId);
      this.recorder.addHttp({
        source: 'browser',
        phase: 'body',
        requestId,
        method: request?.method ?? 'GET',
        url: response.url,
        resourceType: response.resourceType,
        statusCode: response.status,
        durationMs: null,
        requestHeaders: request?.headers ?? {},
        requestBody: request?.body ?? null,
        responseHeaders: response.headers,
        body: null,
        error:
          error instanceof Error
            ? `Response body capture failed: ${error.message}`
            : 'Response body capture failed.',
      });
    }
  }

  private async ensureDebuggerAttached(): Promise<boolean> {
    if (this.contents.isDestroyed()) return false;
    if (this.contents.debugger.isAttached()) return true;
    try {
      this.contents.debugger.attach('1.3');
      const profile = this.recorder.captureProfile;
      await this.contents.debugger.sendCommand('Network.enable', {
        maxTotalBufferSize: this.lessonCollector
          ? Math.max(profile.totalBufferLimitBytes, LESSON_BUFFER_LIMIT_BYTES)
          : profile.totalBufferLimitBytes,
        maxResourceBufferSize: this.lessonCollector
          ? Math.max(
              profile.resourceBufferLimitBytes,
              LESSON_RESPONSE_LIMIT_BYTES,
            )
          : profile.resourceBufferLimitBytes,
        maxPostDataSize: profile.postDataLimitBytes,
      });
      this.#deepCaptureError = null;
      return true;
    } catch (error: unknown) {
      if (this.contents.debugger.isAttached()) {
        this.#manualDetach = true;
        this.contents.debugger.detach();
      }
      this.#deepCapture = false;
      this.#deepCaptureError =
        error instanceof Error ? error.message : '无法监听浏览器课堂数据';
      return false;
    }
  }
}

function isPresentationResponseUrl(value: string): boolean {
  try {
    const { pathname } = new URL(value);
    return pathname.includes('presentation') && pathname.includes('fetch');
  } catch {
    return false;
  }
}

function isClassroomReportUrl(value: string): boolean {
  try {
    return isClassroomReportResponse(new URL(value).pathname);
  } catch {
    return false;
  }
}

function isProblemSubmissionResponseUrl(value: string): boolean {
  try {
    return isProblemSubmissionResponse(new URL(value).pathname);
  } catch {
    return false;
  }
}

function isCapturableResponse(
  response: CdpResponseMetadata,
  captureBinaryBodies: boolean,
): boolean {
  return (
    ['XHR', 'Fetch'].includes(response.resourceType) &&
    (captureBinaryBodies || /json|text|javascript|xml/i.test(response.mimeType))
  );
}

function flattenHeaders(
  headers: Readonly<Record<string, string[] | string>> | undefined,
): Readonly<Record<string, string>> {
  if (!headers) return {};
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      Array.isArray(value) ? value.join('\n') : value,
    ]),
  );
}

function flattenUnknownHeaders(
  headers: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, string>> {
  if (!headers) return {};
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key, String(value)]),
  );
}
