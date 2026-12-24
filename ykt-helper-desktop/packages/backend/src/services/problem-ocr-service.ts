import { createHash } from 'node:crypto';
import { ProblemType } from '@ykt/contracts';
import { parseOcrQuestion } from './ocr-question.js';
import type {
  GeneratedTextResult,
  Presentation,
  ProblemContext,
  ProblemOcr,
} from '@ykt/contracts';
import type { AppDataStore } from '@ykt/storage';

export interface OcrRecipe {
  profileId: string;
  model: string;
  identity: string;
}
interface Task {
  requested: boolean;
  expiresAt?: number;
  key: string;
  imageUrl: string;
  recipe: OcrRecipe;
  view: ProblemOcr;
  promise: Promise<string | null>;
  resolve(value: string | null): void;
}
interface Binding {
  key: string;
  fingerprint: string;
  task: Task;
}
interface Dependencies {
  storage: AppDataStore;
  autoEnabled?(): Promise<boolean>;
  recipe(): Promise<OcrRecipe | 'unsupported' | null>;
  image(problem: ProblemContext): string | null;
  recognize(
    image: string,
    signal: AbortSignal,
    recipe: OcrRecipe,
  ): Promise<GeneratedTextResult>;
  prepareImage?(url: string, signal: AbortSignal): Promise<string>;
}

export function usableOcr(text: string) {
  return /[\p{L}\p{N}]/u.test(
    text.replace(/无法辨认|无法识别|未识别到文字/gu, ''),
  );
}

export class ProblemOcrService {
  readonly #tasks = new Map<string, Task>();
  readonly #bindings = new Map<string, Binding>();
  readonly #queue: Task[] = [];
  readonly #controllers = new Set<AbortController>();
  #running = true;
  #active = 0;
  constructor(private readonly deps: Dependencies) {}

  async enqueuePresentation(
    presentation: Presentation,
    retryFailures = false,
  ): Promise<void> {
    if (this.deps.autoEnabled && !(await this.deps.autoEnabled())) return;
    for (const slide of presentation.slides) {
      if (slide.problem && slide.imageUrl) {
        const existing = this.#bindings.get(slide.problem.id);
        if (retryFailures && existing?.task.view.status === 'failed')
          this.#tasks.delete(existing.key);
        await this.ensure(
          {
            ...slide.problem,
            status: 'locked',
            unlockedAt: null,
            deadlineAt: null,
          },
          false,
        );
      }
    }
  }

  peek(problem: ProblemContext): ProblemOcr | undefined {
    const binding = this.#bindings.get(problem.id);
    if (binding?.fingerprint !== this.fingerprint(problem)) return undefined;
    if (this.evictIfExpired(binding.task)) {
      this.#bindings.delete(problem.id);
      return undefined;
    }
    const view = { ...binding.task.view };
    if (view.status !== 'ready') return view;
    const parsed = parseOcrQuestion(
      view.text,
      problem.options.length || undefined,
    );
    const choice =
      problem.type === ProblemType.SingleChoice ||
      problem.type === ProblemType.MultipleChoice ||
      problem.type === ProblemType.Poll;
    if (!choice) return { ...view, prompt: view.text, options: [] };
    if (
      !parsed.optionMappingIssue &&
      problem.options.length > 0 &&
      parsed.options.length !== problem.options.length
    ) {
      parsed.optionMappingIssue =
        'OCR 选项数量与接口不一致，请核对官方课件后再作答。';
      parsed.options = [];
      parsed.prompt = view.text;
    }
    return { ...view, ...parsed };
  }

  async text(
    problem: ProblemContext,
    expected?: Pick<OcrRecipe, 'profileId' | 'model'>,
    retryFailed = false,
  ): Promise<string | null> {
    const task = await this.ensure(problem, true, expected, retryFailed).catch(
      () => null,
    );
    if (!task) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      task.promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 90_000);
        timer.unref?.();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    return this.#running &&
      !this.evictIfExpired(task) &&
      this.#bindings.get(problem.id)?.task === task &&
      this.fingerprint(problem) === this.#bindings.get(problem.id)?.fingerprint
      ? result
      : null;
  }

  stop(): void {
    this.#running = false;
    for (const controller of this.#controllers) controller.abort();
    for (const task of this.#queue.splice(0)) task.resolve(null);
    for (const task of this.#tasks.values()) {
      if (task.view.status === 'queued' || task.view.status === 'running')
        task.resolve(null);
    }
  }

  private fingerprint(problem: ProblemContext): string {
    return digest(
      JSON.stringify([
        problem.lessonId,
        problem.slideId,
        stableImage(this.deps.image(problem) ?? ''),
        problem.prompt,
        problem.options,
      ]),
    );
  }

  private evictIfExpired(task: Task): boolean {
    if (task.expiresAt === undefined || task.expiresAt > Date.now())
      return false;
    // Other problems may still refer to the old task after a refresh.
    if (this.#tasks.get(task.key) === task) this.#tasks.delete(task.key);
    return true;
  }

  private async ensure(
    problem: ProblemContext,
    priority: boolean,
    expected?: Pick<OcrRecipe, 'profileId' | 'model'>,
    retryFailed = false,
  ): Promise<Task | null> {
    if (!this.#running) return null;
    const imageUrl = this.deps.image(problem);
    if (!imageUrl) return null;
    const recipe = await this.deps.recipe();
    if (!this.#running) return null;
    const fingerprint = this.fingerprint(problem);
    if (!recipe || recipe === 'unsupported') {
      const view: ProblemOcr = {
        status: 'unavailable',
        text: '',
        message:
          recipe === 'unsupported'
            ? '无法确认当前 OCR 模型支持图片，请选择支持图片输入的 OCR 模型，或在课件页手动识别文字。'
            : '未找到 AI 配置或 API 密钥，请在 AI 设置中检查当前配置。',
      };
      const task: Task = {
        requested: priority,
        key: '',
        imageUrl,
        recipe: { profileId: '', model: '', identity: '' },
        view,
        promise: Promise.resolve(null),
        resolve: () => {},
      };
      this.#bindings.set(problem.id, { key: '', fingerprint, task });
      return null;
    }
    if (
      expected &&
      (recipe.profileId !== expected.profileId ||
        recipe.model !== expected.model)
    )
      return null;
    const key = `problem-ocr:v1:${digest(JSON.stringify([stableImage(imageUrl), recipe.identity]))}`;
    let task = this.#tasks.get(key);
    if (
      !task ||
      this.evictIfExpired(task) ||
      (retryFailed && task.view.status === 'failed')
    ) {
      let resolve!: (value: string | null) => void;
      const promise = new Promise<string | null>((done) => {
        resolve = done;
      });
      task = {
        requested: priority,
        key,
        imageUrl,
        recipe,
        promise,
        resolve,
        view: { status: 'queued', text: '', message: '题目页 OCR 已排队。' },
      };
      this.#tasks.set(key, task);
      this.#queue.push(task);
    } else if (task.view.status === 'queued') {
      task.imageUrl = imageUrl; // Refresh expiring signed image links before download.
    }
    this.#bindings.set(problem.id, { key, fingerprint, task });
    if (priority) task.requested = true;
    if (priority && task.view.status === 'queued') {
      const index = this.#queue.indexOf(task);
      if (index >= 0) {
        this.#queue.splice(index, 1);
        this.#queue.unshift(task);
      }
    }
    this.pump();
    return task;
  }

  private pump(): void {
    while (this.#running && this.#active < 2 && this.#queue.length) {
      const task = this.#queue.shift()!;
      this.#active++;
      task.view = {
        status: 'running',
        text: '',
        message: '正在自动识别题目页。',
      };
      void this.run(task).finally(() => {
        this.#active--;
        this.pump();
      });
    }
  }

  private async run(task: Task): Promise<void> {
    const controller = new AbortController();
    this.#controllers.add(controller);
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(80_000),
    ]);
    try {
      const cached = await this.deps.storage.getDocument(task.key);
      let text = '';
      let expiresAt = cached?.expiresAt ? Date.parse(cached.expiresAt) : 0;
      if (cached && expiresAt > Date.now()) {
        const value = cached.value as Partial<
          Pick<OcrRecipe, 'model' | 'profileId'>
        > & { text?: unknown };
        if (
          value?.model === task.recipe.model &&
          value.profileId === task.recipe.profileId &&
          typeof value.text === 'string' &&
          usableOcr(value.text)
        )
          text = value.text.trim();
      }
      if (!text) {
        const image = this.deps.prepareImage
          ? await this.deps.prepareImage(task.imageUrl, signal)
          : task.imageUrl;
        if (signal.aborted || !this.#running) throw new Error('OCR 已停止。');
        // The user may have disabled background OCR while this task was queued.
        if (
          this.deps.autoEnabled &&
          !(await this.deps.autoEnabled()) &&
          !task.requested
        ) {
          this.#tasks.delete(task.key);
          task.view = {
            status: 'unavailable',
            text: '',
            message: '已关闭自动识别。',
          };
          task.resolve(null);
          return;
        }
        const result = await this.deps.recognize(image, signal, task.recipe);
        if (
          result.profileId !== task.recipe.profileId ||
          result.model !== task.recipe.model
        )
          throw new Error('OCR 模型已变化，请重新进入课堂识别。');
        text = result.text.trim().slice(0, 32_000);
        if (!usableOcr(text)) throw new Error('OCR 没有识别到文字。');
        if (!this.#running || signal.aborted) throw new Error('OCR 已停止。');
        expiresAt = Date.now() + 7 * 86400_000;
        await this.deps.storage.putDocument({
          key: task.key,
          kind: 'courseware',
          value: { text, profileId: result.profileId, model: result.model },
          updatedAt: new Date().toISOString(),
          expiresAt: new Date(expiresAt).toISOString(),
        });
      }
      if (!this.#running) {
        task.resolve(null);
        return;
      }
      task.expiresAt = expiresAt;
      task.view = {
        status: 'ready',
        text,
        message: '已自动识别，AI 分析使用此题干及选项文字。',
      };
      task.resolve(text);
      await this.log('info', '题目页自动 OCR 完成。', task);
    } catch (error) {
      task.view = {
        status: 'failed',
        text: '',
        message: '自动 OCR 失败，AI 分析回退原始题目与图片。',
      };
      task.resolve(null);
      if (this.#running) await this.log('warn', task.view.message, task, error);
    } finally {
      this.#controllers.delete(controller);
    }
  }

  private async log(
    level: 'info' | 'warn',
    message: string,
    task: Task,
    error?: unknown,
  ): Promise<void> {
    try {
      await this.deps.storage.appendLog({
        level,
        scope: 'problem-ocr',
        message,
        details: {
          cacheKey: task.key,
          profileId: task.recipe.profileId,
          model: task.recipe.model,
          ...(error instanceof Error ? { error: error.message } : {}),
        },
      });
    } catch {
      /* Diagnostics must not affect classroom collection. */
    }
  }
}

function stableImage(value: string): string {
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) {
      if (/^(token|e|expires|signature|authorization)$/i.test(key))
        url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return value;
  }
}
function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
