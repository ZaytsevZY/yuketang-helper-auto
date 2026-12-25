import {
  ErrorCode,
  liveReminder,
  TimeExtensions,
  type TimeExtension,
  YuketangError,
  type AnswerInput,
  type AnswerValue,
  type BrowserEnvironment,
  type ClassroomNotice,
  type ClassroomSimulationAction,
  type ClassroomSimulationState,
  type Lesson,
  type Presentation,
  type ProblemContext,
  type ProblemOcr,
  type SubmissionResult,
  type UserProfile,
} from '@ykt/contracts';
import {
  normalizeTimestamp,
  type ActiveLesson,
  type BrowserArchivedPresentationObservation,
  type YuketangActiveClient,
} from '@ykt/routing';
import type { AppDataStore } from '@ykt/storage';

import type { LessonRepository } from '../repositories/lesson-repository.js';
import {
  LessonStateMachine,
  systemClock,
  type Clock,
} from '../workflows/lesson-state-machine.js';
import { AnswerService, planSubmission } from './answer-service.js';
import { ProblemService } from './problem-service.js';
import { ClassroomTimeline } from './classroom-timeline.js';
import { getRealtimeEvent, findEntity, firstText } from './classroom-events.js';

const simulationLessonId = 'local-classroom-simulator';
const noticeDedupeWindow = 60_000;

export function isClassroomSimulationLesson(lessonId: string): boolean {
  return lessonId === simulationLessonId;
}

export class ActiveLessonService {
  readonly #timelines = new Map<string, ClassroomTimeline>();
  readonly #remoteLessons = new Map<string, ActiveLesson>();
  readonly #environments = new Map<string, BrowserEnvironment>();
  readonly #problems: ProblemService;
  readonly #answers = new AnswerService();
  readonly #stopArchivedCollection: () => void;
  readonly #noticeTimes = new Map<string, number>();
  readonly #pendingUnlocks = new Map<
    string,
    Map<string, Record<string, unknown>>
  >();
  readonly #pendingPublishes = new Map<string, Record<string, unknown>[]>();
  readonly #connectedLessons = new Map<BrowserEnvironment, string>();
  #simulation: ClassroomSimulationState = {
    lessonId: simulationLessonId,
    status: 'upcoming',
    currentSlide: 1,
    publishedProblemIds: [],
    lastEvent: '尚未启动',
  };

  constructor(
    private readonly client: YuketangActiveClient,
    private readonly repository: LessonRepository,
    private readonly storage: AppDataStore,
    private readonly clock: Clock = systemClock,
    private readonly onNotice: (notice: ClassroomNotice) => void = () => {},
    private readonly onPresentation: (
      presentation: Presentation,
    ) => void = () => {},
    getOcr?: (problem: ProblemContext) => ProblemOcr | undefined,
  ) {
    this.#problems = new ProblemService(
      repository,
      clock,
      this.#answers,
      getOcr,
    );
    this.#stopArchivedCollection = this.client.onArchivedPresentation(
      (observation) => this.applyArchivedPresentation(observation),
    );
  }

  async refreshUser(environment: BrowserEnvironment): Promise<UserProfile> {
    const activeUser = await this.client.getUser(environment);
    const user: UserProfile = {
      environment,
      id: activeUser.id,
      name: activeUser.name,
      updatedAt: new Date(this.clock.now()).toISOString(),
    };
    await this.storage.saveUser(user);
    return user;
  }

  async refreshLessons(
    environment: BrowserEnvironment,
    archivedLessonId?: string,
  ): Promise<readonly Lesson[]> {
    if (archivedLessonId)
      await this.client.collectArchivedReport(environment, archivedLessonId);
    const lessons = await this.client.listLessons(environment);
    for (const lesson of lessons) {
      this.#remoteLessons.set(lesson.id, lesson);
      this.#environments.set(lesson.id, environment);
      this.repository.upsertLesson({
        id: lesson.id,
        title: lesson.title,
        status: lesson.status,
      });
    }
    return this.listLessons(environment);
  }

  listLessons(environment: BrowserEnvironment): readonly Lesson[] {
    return this.repository
      .listLessons()
      .filter(
        (lesson) =>
          !isClassroomSimulationLesson(lesson.id) &&
          this.#environments.get(lesson.id) === environment,
      );
  }

  private timeline(environment: BrowserEnvironment, lessonId: string) {
    const key = environment + ':' + lessonId;
    let timeline = this.#timelines.get(key);
    if (!timeline) {
      timeline = new ClassroomTimeline(lessonId);
      this.#timelines.set(key, timeline);
    }
    return timeline;
  }

  listTimeline(environment: BrowserEnvironment, lessonId: string) {
    return this.#timelines.get(environment + ':' + lessonId)?.list() ?? [];
  }

  async connectLesson(
    environment: BrowserEnvironment,
    lessonId: string,
  ): Promise<BrowserEnvironment> {
    const remote =
      this.#remoteLessons.get(lessonId) ??
      this.archivedLessonForBrowserCollection(lessonId);
    if (!remote) {
      throw new YuketangError({
        code: ErrorCode.NotFound,
        message: `Lesson ${lessonId} was not found in the active list.`,
      });
    }
    const knownEnvironment = this.#environments.get(lessonId);
    const connectedEnvironment = knownEnvironment ?? environment;
    const session = this.repository.upsertLesson({
      id: remote.id,
      title: remote.title,
      status: remote.status,
    });
    if (!this.client.usesBrowserCollection) {
      await this.client.checkin(
        connectedEnvironment,
        lessonId,
        remote.classroomId ?? undefined,
      );
    }
    if (!this.client.usesBrowserCollection && remote.presentationId) {
      const presentation = await this.client.fetchPresentation(
        connectedEnvironment,
        lessonId,
        remote.presentationId,
      );
      await this.applyPresentation(
        connectedEnvironment,
        lessonId,
        presentation,
      );
    }
    this.#environments.set(lessonId, connectedEnvironment);
    const previousLessonId = this.#connectedLessons.get(connectedEnvironment);
    if (previousLessonId && previousLessonId !== lessonId) {
      this.client.closeLesson(previousLessonId);
      this.repository.getSession(previousLessonId)?.display.clear();
      await this.storage.appendLog({
        level: 'info',
        scope: 'lesson',
        message: '已切换官方课堂采集器。',
        details: {
          environment: connectedEnvironment,
          previousLessonId,
          lessonId,
        },
      });
    }
    if (remote.presentationId && previousLessonId !== lessonId)
      session.display.presentationId = remote.presentationId;
    this.client.connectLesson(
      connectedEnvironment,
      lessonId,
      (message) => {
        if (this.#environments.get(lessonId) === connectedEnvironment)
          return this.handleMessage(lessonId, message);
      },
      remote.presentationId,
    );
    this.#connectedLessons.set(connectedEnvironment, lessonId);
    return connectedEnvironment;
  }

  private archivedLessonForBrowserCollection(
    lessonId: string,
  ): ActiveLesson | null {
    if (!this.client.usesBrowserCollection) return null;
    const lesson = this.repository.getSession(lessonId)?.lesson;
    if (lesson?.status !== 'ended') return null;
    return { ...lesson, classroomId: null, presentationId: null };
  }

  async submitAnswer(input: AnswerInput): Promise<SubmissionResult> {
    const problem = this.#problems.getProblem(input.problemId);
    const validation = this.#problems.validateAnswer(input);
    if (!validation.valid || !validation.normalizedAnswer) {
      throw new YuketangError({
        code: ErrorCode.InvalidArgument,
        message: validation.issues.join('; '),
      });
    }
    const environment = this.#environments.get(problem.lessonId);
    if (!environment) {
      throw new YuketangError({
        code: ErrorCode.NotAuthenticated,
        message: 'Lesson is not connected.',
      });
    }
    const route = await this.#submitWithTokenRefresh(
      environment,
      problem,
      validation.normalizedAnswer,
      input.forceRetry ?? false,
    );
    this.repository
      .getSession(problem.lessonId)
      ?.answerProblem(problem.id, validation.normalizedAnswer);
    return {
      problemId: problem.id,
      status: 'submitted',
      route,
      submittedAt: new Date(this.clock.now()).toISOString(),
    };
  }

  async #submitWithTokenRefresh(
    environment: BrowserEnvironment,
    problem: ProblemContext,
    answer: AnswerValue,
    forceRetry: boolean,
    retried = false,
  ): Promise<'answer' | 'retry'> {
    const plan = planSubmission({
      problem,
      answer,
      now: this.clock.now(),
      startTime: problem.unlockedAt,
      endTime: problem.deadlineAt,
      ...(forceRetry ? { forceRetry: true } : {}),
    });
    try {
      await this.client.submit(environment, problem.lessonId, plan);
      return plan.route;
    } catch (error) {
      if (retried || !this.#isTokenExpiredError(error)) {
        throw error;
      }
      try {
        const refreshed = await this.client.checkin(
          environment,
          problem.lessonId,
          this.#remoteLessons.get(problem.lessonId)?.classroomId ?? undefined,
        );
        if (!refreshed.lessonToken) {
          throw new YuketangError({
            code: ErrorCode.NotAuthenticated,
            message: 'Unable to refresh the lesson token.',
          });
        }
      } catch (refreshError) {
        const submitError = errorMessage(error);
        const refreshErrorMessage = errorMessage(refreshError);
        throw new YuketangError({
          code: ErrorCode.NetworkError,
          message: `Answer submission failed (${submitError}); lesson token refresh failed (${refreshErrorMessage})`,
          details: {
            failurePhase: 'lesson-token-refresh',
            environment,
            lessonId: problem.lessonId,
            submitError,
            refreshError: refreshErrorMessage,
            submissionRoute: plan.route,
            refreshOperation: 'checkin',
          },
        });
      }
      // Recalculate the plan with the current time after re-checkin,
      // in case the deadline was crossed during the checkin round-trip.
      return this.#submitWithTokenRefresh(
        environment,
        problem,
        answer,
        forceRetry,
        true,
      );
    }
  }

  #isTokenExpiredError(error: unknown): boolean {
    if (error instanceof Error) {
      return error.message.includes('code 50004');
    }
    return false;
  }

  getSimulation(): ClassroomSimulationState {
    return { ...this.#simulation };
  }

  async runSimulation(
    action: ClassroomSimulationAction,
  ): Promise<ClassroomSimulationState> {
    if (action === 'reset') {
      await this.resetSimulation();
      return this.getSimulation();
    }
    if (this.#simulation.status !== 'active') await this.resetSimulation();

    if (action === 'show-slide') {
      const nextSlide =
        this.#simulation.currentSlide === 3
          ? 1
          : this.#simulation.currentSlide + 1;
      await this.handleMessage(simulationLessonId, {
        op: 'showpresentation',
        presentation: 'simulation-presentation',
        slideindex: nextSlide,
      });
      this.#simulation = {
        ...this.#simulation,
        currentSlide: nextSlide,
        lastEvent: `教师展示第 ${nextSlide} 页（不触发发布提醒）`,
      };
    } else if (action === 'publish-courseware') {
      await this.handleMessage(simulationLessonId, {
        op: 'publishpresentation',
        presentation: {
          id: 'simulation-presentation',
          title: '本地模拟课件',
        },
      });
      this.#simulation = {
        ...this.#simulation,
        lastEvent: '教师发布课件',
      };
    } else if (
      action === 'publish-problem-object' ||
      action === 'publish-problem-scalar'
    ) {
      const scalar = action === 'publish-problem-scalar';
      const problemId = scalar
        ? 'simulation-problem-scalar'
        : 'simulation-problem-object';
      const slideId = scalar ? 'simulation-slide-3' : 'simulation-slide-2';
      await this.handleMessage(simulationLessonId, {
        op: 'unlockproblem',
        problem: scalar
          ? problemId
          : {
              problemId,
              pres: 'simulation-presentation',
              sid: slideId,
              dt: this.clock.now(),
              limit: 90,
            },
        pres: 'simulation-presentation',
        sid: slideId,
        dt: this.clock.now(),
        limit: 90,
      });
      this.#simulation = {
        ...this.#simulation,
        currentSlide: scalar ? 3 : 2,
        publishedProblemIds: [
          ...new Set([...this.#simulation.publishedProblemIds, problemId]),
        ],
        lastEvent: scalar ? '教师发布标量 ID 题目' : '教师发布对象题目',
      };
    } else if (action === 'finish-lesson') {
      await this.handleMessage(simulationLessonId, { op: 'lessonfinished' });
      this.#simulation = {
        ...this.#simulation,
        status: 'ended',
        lastEvent: '教师结束课堂',
      };
    }
    return this.getSimulation();
  }

  close(): void {
    this.#stopArchivedCollection();
    this.#timelines.clear();
    this.#pendingUnlocks.clear();
    this.#pendingPublishes.clear();
    this.#connectedLessons.clear();
    this.client.close();
  }

  private async applyArchivedPresentation(
    observation: BrowserArchivedPresentationObservation,
  ): Promise<void> {
    this.repository.upsertLesson({
      id: observation.lessonId,
      title:
        observation.lessonTitle ||
        this.repository.getSession(observation.lessonId)?.lesson.title ||
        '已结束课堂',
      status: 'ended',
    });
    this.#environments.set(observation.lessonId, observation.environment);
    if (observation.timeline)
      this.timeline(observation.environment, observation.lessonId).restore(
        observation.timeline,
      );
    // A metadata-only response must not replace already collected slides.
    if (observation.presentation.slides.length === 0) return;
    await this.applyPresentation(
      observation.environment,
      observation.lessonId,
      observation.presentation,
    );
  }

  private async handleMessage(lessonId: string, value: unknown): Promise<void> {
    const message = record(value);
    const session = this.repository.getSession(lessonId);
    if (!message || !session) return;
    const source = stringId(
      message.lessonid ?? message.lessonId ?? message.lesson_id,
    );
    if (source !== null && source !== lessonId) return;
    const machine = new LessonStateMachine(session, this.clock);
    if (message.op === 'collectiondisconnected') {
      session.display.clear();
      return;
    }
    if (message.op === 'collectionerror') {
      await this.storage.appendLog({
        level: 'error',
        scope: 'lesson',
        message: '官方课堂数据解析失败。',
        details: {
          lessonId,
          error: String(message.error ?? '未知错误'),
        },
      });
      return;
    }
    if (message.op === 'presentationloaded') {
      const presentation = message.presentation as Presentation | undefined;
      const environment = this.#environments.get(lessonId);
      if (environment && presentation?.lessonId === lessonId) {
        await this.applyPresentation(environment, lessonId, presentation);
      }
      return;
    }
    const event = getRealtimeEvent(message);
    const environment = this.#environments.get(lessonId);
    if (environment && session.lesson.status === 'active') {
      this.timeline(environment, lessonId).observe(
        message,
        event,
        this.clock.now(),
        event?.kind === 'random-pick'
          ? this.client.sessions.userId(environment)
          : null,
      );
    }
    if (!event) return;
    if (event.kind === 'display') {
      const deckId = event.presentationId ?? session.display.presentationId;
      const deck = deckId ? session.presentations.get(deckId) : undefined;
      if (session.lesson.status === 'active')
        session.display.apply(event, deck?.slides.length);
      return;
    }
    if (
      event.kind === 'random-pick' ||
      event.kind === 'classroom-notification'
    ) {
      if (!environment || session.lesson.status !== 'active') return;
      const notice = liveReminder(
        event,
        lessonId,
        this.client.sessions.userId(environment),
      );
      if (notice)
        this.emitNotice({ ...notice, lessonId, occurredAt: this.clock.now() });
      return;
    }
    if (event.kind === 'extendtime') {
      if (session.lesson.status === 'active')
        this.extendDeadline(machine, lessonId, event);
      return;
    }
    if (event.kind === 'lessonfinished') {
      this.#pendingUnlocks.delete(lessonId);
      this.#pendingPublishes.delete(lessonId);
      machine.apply({
        type: 'lesson.ended',
        lessonId,
        occurredAt: this.clock.now(),
      });
      this.emitNotice({
        kind: 'lesson-finished',
        lessonId,
        dedupeKey: `lesson-finished:${lessonId}`,
        title: '课堂已结束',
        detail: session.lesson.title,
        occurredAt: this.clock.now(),
      });
      return;
    }
    if (event.kind === 'timeline') {
      const timeline = Array.isArray(event.timeline) ? event.timeline : [];
      for (const item of timeline) {
        const piece = record(item);
        if (piece?.type === 'problem')
          await this.applyUnlock(machine, lessonId, piece);
      }
      return;
    }
    if (event.kind === 'unlockproblem') {
      await this.applyUnlock(machine, lessonId, event.problem);
      return;
    }
    if (event.kind === 'answered') {
      const result = machine.apply({
        type: 'problem.answered',
        lessonId,
        occurredAt: this.clock.now(),
        problemId: event.problemId,
        answer: event.answer,
      });
      if (result.applied) {
        await this.storage.appendLog({
          level: 'info',
          scope: 'lesson',
          message: '已同步官方页面作答状态。',
          details: { lessonId, problemId: event.problemId },
        });
      }
      return;
    }
    if (event.kind === 'publish') {
      if (session.lesson.status === 'ended') return;
      this.emitNotice({
        ...event.notice,
        lessonId,
        occurredAt: this.clock.now(),
      });

      // For assessment publishes, try to apply the problem to session
      if (event.notice.kind === 'assessment-publish' && event.rawMessage) {
        await this.applyProblemFromPublish(machine, lessonId, event.rawMessage);
      }
      return;
    }
  }

  private async applyPresentation(
    environment: BrowserEnvironment,
    lessonId: string,
    presentation: Presentation,
  ): Promise<void> {
    const session = this.repository.getSession(lessonId);
    if (!session) return;
    new LessonStateMachine(session, this.clock).apply({
      type: 'presentation.loaded',
      lessonId,
      occurredAt: this.clock.now(),
      presentation,
    });
    await this.storage.putDocument({
      key: `${environment}:presentation:${presentation.id}`,
      kind: 'presentation',
      value: JSON.parse(JSON.stringify(presentation)),
      updatedAt: new Date(this.clock.now()).toISOString(),
      expiresAt: new Date(
        this.clock.now() + 7 * 24 * 60 * 60 * 1000,
      ).toISOString(),
    });
    await this.storage.appendLog({
      level: 'info',
      scope: 'lesson',
      message: '已从官方页面收集课件。',
      details: {
        lessonId,
        presentationId: presentation.id,
        slideCount: presentation.slides.length,
      },
    });
    await this.replayPendingUnlocks(lessonId);
    this.onPresentation(presentation);
    await this.replayPendingPublishes(lessonId);
  }

  private extendDeadline(
    machine: LessonStateMachine,
    lessonId: string,
    event: TimeExtension,
  ): void {
    const session = machine.session;
    const now = this.clock.now();
    const pending = this.#pendingUnlocks.get(lessonId);
    let id = event.problemId;
    if (!id) {
      // Older servers may omit the question id. Never guess between open questions.
      const candidates = [...session.problemStates.values()].filter(
        (state) =>
          state.status === 'available' &&
          state.deadlineAt !== null &&
          state.deadlineAt > now,
      );
      if (pending?.size || candidates.length !== 1) return;
      id = candidates[0]!.problemId;
    }
    const waiting = pending?.get(id);
    const state = session.problemStates.get(id);
    const extensions = session.extensions.get(id) ?? new TimeExtensions();
    if (waiting) {
      const start = normalizeTimestamp(waiting.dt ?? waiting.unlockedAt);
      const limit = numberValue(waiting.limit);
      if (start === null || !limit || limit <= 0) return;
      const previous = start + limit * 1000;
      const next = extensions.extend(event, start, previous, now);
      if (next === previous) return;
      waiting.limit = (next - start) / 1000;
    } else {
      if (!state || state.unlockedAt === null || state.deadlineAt === null)
        return;
      const deadlineAt = extensions.extend(
        event,
        state.unlockedAt,
        state.deadlineAt,
        now,
      );
      if (deadlineAt === state.deadlineAt) return;
      session.unlockProblem(
        id,
        state.presentationId,
        state.slideId,
        state.unlockedAt,
        deadlineAt,
        now,
      );
    }
    session.extensions.set(id, extensions);
    const environment = this.#environments.get(lessonId);
    if (environment)
      this.timeline(environment, lessonId).extend(
        id,
        event.seconds,
        event.at ?? now,
        event.key,
      );
  }

  private async applyUnlock(
    machine: LessonStateMachine,
    lessonId: string,
    unlocked: Record<string, unknown>,
  ): Promise<void> {
    const problemId = stringId(
      unlocked.problemId ?? unlocked.problem_id ?? unlocked.prob ?? unlocked.id,
    );
    if (!problemId) {
      await this.logUnlockBindingIssue(lessonId, null, 'problem id is missing');
      return;
    }
    const problem = machine.session.problems.get(problemId);
    if (!problem) {
      if (this.deferUnlock(lessonId, problemId, unlocked)) {
        await this.storage.appendLog({
          level: 'info',
          scope: 'lesson',
          message: '题目事件等待课件绑定。',
          details: {
            lessonId,
            problemId,
            reason: 'problem is not loaded',
          },
        });
      }
      return;
    }
    const unlockedAt =
      normalizeTimestamp(unlocked.dt ?? unlocked.unlockedAt) ??
      this.clock.now();
    const limitSeconds = numberValue(unlocked.limit);
    const receivedPresentationId = stringId(
      unlocked.pres ?? unlocked.presentationId,
    );
    const receivedSlideId = stringId(
      unlocked.slideId ?? unlocked.slide_id ?? unlocked.sid,
    );
    if (
      (receivedPresentationId !== null &&
        receivedPresentationId !== problem.presentationId) ||
      (receivedSlideId !== null && receivedSlideId !== problem.slideId)
    ) {
      await this.storage.appendLog({
        level: 'warn',
        scope: 'lesson',
        message: '题目事件关联已按题目 ID 修正。',
        details: {
          lessonId,
          problemId,
          receivedPresentationId,
          receivedSlideId,
          presentationId: problem.presentationId,
          slideId: problem.slideId,
        },
      });
    }
    const result = machine.apply({
      type: 'problem.unlocked',
      lessonId,
      occurredAt: this.clock.now(),
      problemId,
      presentationId: problem.presentationId,
      slideId: problem.slideId,
      unlockedAt,
      deadlineAt:
        limitSeconds !== null && limitSeconds > 0
          ? unlockedAt + limitSeconds * 1000
          : null,
    });
    if (!result.applied) {
      if (
        result.reason === 'presentation is not loaded' ||
        result.reason === 'slide is not loaded'
      ) {
        if (this.deferUnlock(lessonId, problemId, unlocked)) {
          await this.storage.appendLog({
            level: 'info',
            scope: 'lesson',
            message: '题目事件等待课件绑定。',
            details: { lessonId, problemId, reason: result.reason },
          });
        }
        return;
      }
      await this.logUnlockBindingIssue(lessonId, problemId, result.reason);
      return;
    }
    this.removePendingUnlock(lessonId, problemId);
    await this.storage.appendLog({
      level: 'info',
      scope: 'lesson',
      message: '已从官方课堂收集题目事件。',
      details: { lessonId, problemId },
    });
    this.emitNotice({
      kind: 'problem-start',
      lessonId,
      dedupeKey: `problem-start:${lessonId}:${problemId}`,
      title: '习题已发布',
      detail: problem.prompt || '教师开启了一道可作答的习题',
      occurredAt: this.clock.now(),
    });
  }

  private async applyProblemFromPublish(
    machine: LessonStateMachine,
    lessonId: string,
    message: Record<string, unknown>,
  ): Promise<void> {
    // Recheck for each replayed event: the lesson may end between awaits.
    if (machine.session.lesson.status === 'ended') return;

    const problemId =
      firstText(message, ['problemId', 'problem_id', 'problemid', 'id']) ||
      firstText(findEntity(message), [
        'problemId',
        'problem_id',
        'problemid',
        'id',
      ]);

    if (!problemId) return;

    const problem = machine.session.problems.get(problemId);
    if (!problem) {
      this.deferPublish(lessonId, problemId, message);
      await this.storage.appendLog({
        level: 'info',
        scope: 'lesson',
        message: '题目发布事件已接收，等待题目数据加载。',
        details: { lessonId, problemId },
      });
      return;
    }

    machine.apply({
      type: 'problem.published',
      lessonId,
      occurredAt: this.clock.now(),
      problem,
    });

    this.emitNotice({
      kind: 'problem-start',
      lessonId,
      dedupeKey: `problem-start:${lessonId}:${problemId}`,
      title: '习题已发布',
      detail: problem.prompt || '教师开启了一道可作答的习题',
      occurredAt: this.clock.now(),
    });

    await this.storage.appendLog({
      level: 'info',
      scope: 'lesson',
      message: '已应用题目发布事件到状态机。',
      details: { lessonId, problemId },
    });
  }

  private async replayPendingUnlocks(lessonId: string): Promise<void> {
    const pending = this.#pendingUnlocks.get(lessonId);
    const session = this.repository.getSession(lessonId);
    if (!pending || !session) return;
    const machine = new LessonStateMachine(session, this.clock);
    for (const unlocked of [...pending.values()]) {
      await this.applyUnlock(machine, lessonId, unlocked);
    }
  }

  private deferUnlock(
    lessonId: string,
    problemId: string,
    unlocked: Record<string, unknown>,
  ): boolean {
    let pending = this.#pendingUnlocks.get(lessonId);
    if (!pending) {
      pending = new Map();
      this.#pendingUnlocks.set(lessonId, pending);
    }
    const firstObservation = !pending.has(problemId);
    const previous = pending.get(problemId);
    if (
      previous &&
      previous.dt != null &&
      previous.dt === unlocked.dt &&
      Number(previous.limit) >= Number(unlocked.limit)
    )
      return false;
    pending.set(problemId, { ...unlocked });
    return firstObservation;
  }

  private removePendingUnlock(lessonId: string, problemId: string): void {
    const pending = this.#pendingUnlocks.get(lessonId);
    if (!pending) return;
    pending.delete(problemId);
    if (pending.size === 0) this.#pendingUnlocks.delete(lessonId);
  }

  private deferPublish(
    lessonId: string,
    problemId: string,
    message: Record<string, unknown>,
  ): void {
    const pending = this.#pendingPublishes.get(lessonId);
    if (pending) {
      pending.push({ ...message });
    } else {
      this.#pendingPublishes.set(lessonId, [{ ...message }]);
    }
  }

  private async replayPendingPublishes(lessonId: string): Promise<void> {
    const pending = this.#pendingPublishes.get(lessonId);
    if (!pending || pending.length === 0) return;
    this.#pendingPublishes.delete(lessonId);
    const session = this.repository.getSession(lessonId);
    if (!session) return;
    const machine = new LessonStateMachine(session, this.clock);
    for (const message of pending) {
      await this.applyProblemFromPublish(machine, lessonId, message);
    }
  }

  private async logUnlockBindingIssue(
    lessonId: string,
    problemId: string | null,
    reason: string | null,
  ): Promise<void> {
    await this.storage.appendLog({
      level: 'warn',
      scope: 'lesson',
      message: '官方题目事件无法绑定。',
      details: { lessonId, problemId, reason: reason ?? 'unknown reason' },
    });
  }

  private async resetSimulation(): Promise<void> {
    this.#timelines.delete('standard:' + simulationLessonId);
    for (const key of this.#noticeTimes.keys()) {
      if (key.includes(simulationLessonId)) this.#noticeTimes.delete(key);
    }
    this.repository.upsertLesson({
      id: simulationLessonId,
      title: '本地课堂模拟',
      status: 'active',
    });
    this.#environments.set(simulationLessonId, 'standard');
    await this.applyPresentation('standard', simulationLessonId, {
      id: 'simulation-presentation',
      lessonId: simulationLessonId,
      title: '本地模拟课件',
      width: 1600,
      height: 900,
      slides: [
        {
          id: 'simulation-slide-1',
          index: 0,
          title: '课堂开始',
          imageUrl: null,
          problem: null,
        },
        {
          id: 'simulation-slide-2',
          index: 1,
          title: '对象题目',
          imageUrl: null,
          problem: {
            id: 'simulation-problem-object',
            lessonId: simulationLessonId,
            presentationId: 'simulation-presentation',
            slideId: 'simulation-slide-2',
            type: 'single-choice',
            prompt: '模拟题：Windows 发行版是否收到了对象题目事件？',
            options: ['是', '否'],
            blanks: [],
            result: null,
          },
        },
        {
          id: 'simulation-slide-3',
          index: 2,
          title: '标量题目',
          imageUrl: null,
          problem: {
            id: 'simulation-problem-scalar',
            lessonId: simulationLessonId,
            presentationId: 'simulation-presentation',
            slideId: 'simulation-slide-3',
            type: 'single-choice',
            prompt: '模拟题：标量 problem ID 是否被正确正规化？',
            options: ['是', '否'],
            blanks: [],
            result: null,
          },
        },
      ],
    });
    this.#simulation = {
      lessonId: simulationLessonId,
      status: 'active',
      currentSlide: 1,
      publishedProblemIds: [],
      lastEvent: '模拟课堂已重置',
    };
  }

  private emitNotice(notice: ClassroomNotice): void {
    const previous = this.#noticeTimes.get(notice.dedupeKey);
    if (
      previous !== undefined &&
      notice.occurredAt - previous < noticeDedupeWindow
    ) {
      return;
    }
    this.#noticeTimes.set(notice.dedupeKey, notice.occurredAt);
    this.onNotice(notice);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringId(value: unknown): string | null {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : null;
}

function numberValue(value: unknown): number | null {
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}
