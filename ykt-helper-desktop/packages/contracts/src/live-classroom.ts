// Dependency-free so the userscript and desktop can decode the same wire frames.
type Frame = Record<string, unknown>;

export type DisplayEvent = {
  kind: 'display';
  action: 'restore' | 'show' | 'turn' | 'finish';
  presentationId: string | null;
  page: number | null;
  at: number | null;
};

export type LiveClassroomEvent =
  | DisplayEvent
  | { kind: 'lessonfinished' }
  | {
      kind: 'extendtime';
      problemId: string | null;
      seconds: number;
      key: string | null;
      at: number | null;
    }
  | { kind: 'random-pick'; userId: string; key: string }
  | { kind: 'classroom-notification'; location: boolean; key: string };

function object(value: unknown): Frame {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Frame)
    : {};
}

function id(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? String(value)
    : null;
}

function positive(value: unknown): number | null {
  const n = Number(id(value));
  return n > 0 && Number.isSafeInteger(n) ? n : null;
}

function timestamp(value: unknown): number | null {
  const n = positive(value);
  return n && n < 100_000_000_000 ? n * 1000 : n;
}

export function parseLiveClassroomEvent(
  op: string,
  frame: Frame,
): LiveClassroomEvent | null {
  const event = object(frame.event);
  const key = id(frame.eventId ?? frame.messageId ?? event.id);
  const at = timestamp(event.dt ?? frame.dt);
  const presentationId = id(frame.presentation ?? frame.pres ?? event.pres);
  switch (op) {
    case 'lessonfinished':
      return { kind: 'lessonfinished' };
    case 'hello':
    case 'showpresentation': {
      if (op === 'hello' && frame.message === 'lesson finished')
        return { kind: 'lessonfinished' };
      // A late join can have an older top-level page than the last timeline entry.
      if (op === 'hello' && Array.isArray(frame.timeline)) {
        for (let i = frame.timeline.length - 1; i >= 0; i--) {
          const item = object(frame.timeline[i]);
          if (item.code === 'SHOW_FINISH')
            return {
              kind: 'display',
              action: 'finish',
              presentationId: null,
              page: null,
              at: timestamp(item.dt) ?? at,
            };
          const deck = id(item.pres);
          const page = positive(item.si);
          if (item.type === 'slide' && deck && page) {
            return {
              kind: 'display',
              action: 'restore',
              presentationId: deck,
              page,
              at: timestamp(item.dt) ?? at,
            };
          }
        }
      }
      const page = positive(frame.slideindex);
      if (!presentationId || (frame.slideindex != null && !page)) return null;
      return {
        kind: 'display',
        action: op === 'hello' ? 'restore' : 'show',
        presentationId,
        page,
        at,
      };
    }
    case 'slide':
    case 'slidenav': {
      const slide = object(frame.slide);
      const page = positive(op === 'slidenav' ? slide.si : frame.slideindex);
      return page
        ? {
            kind: 'display',
            action: 'turn',
            presentationId: id(slide.pres) ?? presentationId,
            page,
            at: timestamp(slide.dt) ?? at,
          }
        : null;
    }
    case 'showfinished':
      return event.code === 'SHOW_FINISH'
        ? { kind: 'display', action: 'finish', presentationId, page: null, at }
        : null;
    case 'extendtime': {
      const problem = object(frame.problem);
      const rawId =
        problem.prob ??
        problem.problemId ??
        problem.problemid ??
        problem.id ??
        frame.prob ??
        frame.problemId ??
        frame.problemid ??
        (typeof frame.problem === 'object' ? null : frame.problem);
      const problemId = id(rawId);
      const seconds = positive(problem.extend ?? frame.extend);
      if (!seconds || (rawId != null && !problemId)) return null;
      const time = timestamp(problem.dt) ?? at;
      return {
        kind: 'extendtime',
        problemId,
        seconds,
        key: key ?? id(time),
        at: time,
      };
    }
    case 'callpaused': {
      const userId = id(frame.uid ?? event.uid);
      return event.code === 'RANDOM_PICK' && userId
        ? { kind: 'random-pick', userId, key: key ?? id(at) ?? '' }
        : null;
    }
    case 'notification': {
      if (!Array.isArray(frame.notifications)) return null;
      const items = frame.notifications
        .map(object)
        .filter((item) => id(item.code) || id(item.content));
      if (!items.length) return null;
      const location = items.some(
        (item) => item.code === 'location_checkin_need_sign',
      );
      return {
        kind: 'classroom-notification',
        location,
        key: key ?? id(at) ?? id(items[0]?.code) ?? '',
      };
    }
    default:
      return null;
  }
}

/** One instance per lesson. Wire pages start at 1. Never move the user's selection. */
export class TeacherDisplay {
  presentationId: string | null = null;
  page: number | null = null;
  private lastTime = 0;

  clear(): void {
    this.presentationId = null;
    this.page = null;
    this.lastTime = 0;
  }

  apply(event: DisplayEvent, pageCount?: number): void {
    if (event.page && pageCount && event.page > pageCount) return;
    if (event.at && event.at < this.lastTime) return;
    if (event.action === 'finish') {
      if (event.presentationId && event.presentationId !== this.presentationId)
        return;
      this.presentationId = null;
      this.page = null;
    } else {
      if (
        event.action === 'turn' &&
        event.presentationId &&
        this.presentationId &&
        event.presentationId !== this.presentationId
      )
        return;
      const deck = event.presentationId ?? this.presentationId;
      if (!deck) return;
      this.presentationId = deck;
      this.page = event.page;
    }
    if (event.at) this.lastTime = event.at;
  }
}

export function liveReminder(
  event: Extract<
    LiveClassroomEvent,
    { kind: 'random-pick' | 'classroom-notification' }
  >,
  lessonId: string,
  userId: string | null,
) {
  if (event.kind === 'random-pick' && event.userId !== userId) return null;
  const picked = event.kind === 'random-pick';
  return {
    kind: event.kind,
    dedupeKey: [event.kind, lessonId, event.key].join(':'),
    title: picked ? '随机点名' : '课堂通知',
    detail: picked
      ? '老师点到了你，请查看课堂。'
      : event.location
        ? '请在雨课堂完成位置签到。'
        : '收到新的课堂通知，请打开雨课堂查看。',
  };
}

export type TimeExtension = Extract<LiveClassroomEvent, { kind: 'extendtime' }>;

/** Scope replay protection to a single timed round of a single question. */
export class TimeExtensions {
  private readonly seen = new Set<string>();
  private lastAnonymous: { seconds: number; received: number } | null = null;

  extend(
    event: TimeExtension,
    start: number,
    end: number,
    now: number,
  ): number {
    const next = end + event.seconds * 1000;
    if (!Number.isSafeInteger(next) || (event.at !== null && event.at < start))
      return end;
    if (event.key !== null) {
      if (this.seen.has(event.key)) return end;
      this.seen.add(event.key);
    } else {
      // Identical frames without an event ID or timestamp are ambiguous.
      if (
        this.lastAnonymous?.seconds === event.seconds &&
        now - this.lastAnonymous.received < 2000
      )
        return end;
      this.lastAnonymous = { seconds: event.seconds, received: now };
    }
    return next;
  }
}
