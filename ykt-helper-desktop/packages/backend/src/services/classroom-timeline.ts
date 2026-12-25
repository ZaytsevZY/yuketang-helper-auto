import type { ClassroomTimelineEntry } from '@ykt/contracts';
import { normalizeTimestamp } from '@ykt/routing';
import {
  findEntity,
  normalizeOp,
  type RealtimeEvent,
} from './classroom-events.js';

type Frame = Record<string, unknown>;
type Entry = Omit<ClassroomTimelineEntry, 'id' | 'occurredAt' | 'detail'> & {
  detail?: string;
};

function record(value: unknown): Frame {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Frame)
    : {};
}

function text(value: unknown): string {
  if (typeof value !== 'string') return '';
  const clean = value
    .trim()
    .replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === '\n' || c === '\t' ? c : ''));
  return clean.length > 8192 ? clean.slice(0, 8192) + '…' : clean;
}

function id(value: unknown): string {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? String(value)
    : text(value).slice(0, 128);
}

function time(frame: Frame): number | null {
  const raw = frame.dt ?? frame.timestamp ?? frame.time ?? frame.unlockedAt;
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const at = normalizeTimestamp(raw);
  return at && at > 0 && at <= 8640000000000000 ? at : null;
}

function target(frame: Frame) {
  const presentationId = id(
    frame.pres ??
      frame.presentationId ??
      frame.presentation_id ??
      frame.presentation,
  );
  const slideId = id(frame.sid ?? frame.slideId ?? frame.slide_id);
  // Problem history uses a zero-based slide offset, unlike live page numbers.
  const page =
    frame.type === 'problem' && frame.si != null
      ? Number(id(frame.si) || NaN) + 1
      : Number(id(frame.si ?? frame.slideindex));
  return {
    ...(presentationId ? { presentationId } : {}),
    ...(slideId ? { slideId } : {}),
    ...(Number.isSafeInteger(page) && page > 0 ? { page } : {}),
  };
}

function problem(frame: Frame): Entry {
  const problemId = id(
    frame.prob ??
      frame.problemId ??
      frame.problem_id ??
      frame.problemid ??
      frame.id,
  );
  const seconds = Number(id(frame.limit));
  return {
    kind: 'problem',
    title: '题目发布',
    detail:
      seconds > 0 && Number.isFinite(seconds)
        ? `作答时间 ${seconds} 秒`
        : text(frame.title),
    ...(problemId ? { problemId } : {}),
    ...target(frame),
  };
}

function notification(frame: Frame): Entry {
  const location = frame.code === 'location_checkin_need_sign';
  return {
    kind: 'notification',
    title: location ? '位置签到提醒' : '课堂通知',
    detail:
      text(frame.content) ||
      text(frame.title) ||
      text(frame.body) ||
      (location
        ? '请在雨课堂完成位置签到。'
        : '收到新的课堂通知，请打开雨课堂查看。'),
  };
}

function historical(frame: Frame): Entry | undefined {
  if (frame.type === 'slide') return;
  if (frame.type === 'problem') return problem(frame);
  if (frame.type === 'notification') return notification(frame);
  const detail = text(frame.title);
  switch (frame.code) {
    case 'LESSON_START':
      return { kind: 'lesson', title: '开始上课', detail };
    case 'LESSON_FINISH':
      return { kind: 'lesson', title: '课堂结束', detail };
    case 'START_PRESENTATION':
    case 'SHOW_PRESENTATION':
      return {
        kind: 'courseware',
        title: '课件开始放映',
        detail,
        ...target(frame),
      };
    case 'SHOW_FINISH':
      return {
        kind: 'courseware',
        title: '课件结束放映',
        detail,
        ...target(frame),
      };
    case 'RANDOM_PICK':
      return { kind: 'random-pick', title: '随机点名' };
    default:
      if (frame.type === 'event' && detail)
        return { kind: 'other', title: '课堂活动', detail };
  }
}

/** A bounded read model. Replaying a snapshot must never unlock a question
 * or send a second reminder as a side effect of displaying its history. */
export class ClassroomTimeline {
  private readonly entries = new Map<string, ClassroomTimelineEntry>();
  private sequence = 0;
  constructor(private readonly lessonId: string) {}

  list(): ClassroomTimelineEntry[] {
    return [...this.entries.values()].sort(
      (a, b) => (b.occurredAt ?? 0) - (a.occurredAt ?? 0) || b.id - a.id,
    );
  }

  private add(entry: Entry, at: number | null, key = '', now?: number) {
    const detail = text(entry.detail);
    const subject = entry.problemId || entry.presentationId || '';
    const signature = JSON.stringify([
      entry.kind,
      entry.title,
      subject,
      entry.kind === 'notification' || entry.kind === 'other' ? detail : '',
      // The same event in a snapshot often lacks the live envelope ID.
      at ?? key,
    ]);
    const previous = this.entries.get(signature);
    // Untimed live messages can legitimately recur after a brief retransmit.
    if (previous) {
      if (key || at || !now || now - (previous.occurredAt ?? 0) < 3000) {
        if (!previous.detail && detail) {
          this.entries.set(signature, { ...previous, detail });
        }
        return;
      }
      // Preserve the earlier occurrence when the same text is sent again.
      this.entries.set(String(previous.id), previous);
    }
    const item = {
      ...entry,
      detail,
      id: ++this.sequence,
      occurredAt: at ?? now ?? null,
    };
    this.entries.set(signature, item);
    if (this.entries.size > 300) {
      let oldest = signature;
      let earliest = item;
      for (const [candidate, row] of this.entries) {
        if (
          (row.occurredAt ?? 0) < (earliest.occurredAt ?? 0) ||
          (row.occurredAt === earliest.occurredAt && row.id < earliest.id)
        ) {
          earliest = row;
          oldest = candidate;
        }
      }
      this.entries.delete(oldest);
    }
  }

  restore(rows: unknown) {
    if (!Array.isArray(rows)) return;
    for (const value of rows) {
      const frame = record(value);
      const lesson = id(frame.lessonId ?? frame.lessonid ?? frame.lesson_id);
      if (lesson && lesson !== this.lessonId) continue;
      const item = historical(frame);
      if (item)
        this.add(item, time(frame), id(frame.eventId ?? frame.messageId));
    }
  }

  observe(
    frame: Frame,
    event: RealtimeEvent,
    now: number,
    userId: string | null,
  ) {
    const op = normalizeOp(frame);
    if (op === 'hello' || op === 'showpresentation' || op === 'fetchtimeline')
      this.restore(frame.timeline);
    if (!event) return;
    const meta = record(frame.event);
    const key = id(frame.eventId ?? frame.messageId ?? meta.id);
    const at = time(meta) ?? time(frame);
    const add = (entry: Entry, stamp = at) => this.add(entry, stamp, key, now);
    switch (event.kind) {
      case 'display':
        if (
          event.action === 'show' ||
          (event.action === 'finish' && op === 'showfinished')
        )
          add({
            kind: 'courseware',
            title: event.action === 'show' ? '课件开始放映' : '课件结束放映',
            detail: text(meta.title) || text(frame.title),
            ...target(frame),
            ...(event.presentationId
              ? { presentationId: event.presentationId }
              : {}),
          });
        break;
      case 'lessonfinished':
        add({ kind: 'lesson', title: '课堂结束', detail: text(meta.title) });
        break;
      case 'unlockproblem':
        add(problem(event.problem), time(event.problem) ?? at);
        break;
      case 'publish': {
        const entity = findEntity(frame);
        const courseware = event.notice.kind === 'courseware-publish';
        const presentationId = courseware
          ? id(entity.id ?? frame.presentationId ?? frame.presentation)
          : '';
        const problemId = id(
          entity.problemId ??
            entity.problemid ??
            entity.prob ??
            entity.problem_id,
        );
        add({
          kind: courseware
            ? 'courseware'
            : event.notice.kind === 'assessment-publish'
              ? 'problem'
              : 'other',
          title: event.notice.title,
          detail: event.notice.detail,
          ...(presentationId ? { presentationId } : {}),
          ...(problemId ? { problemId } : {}),
        });
        break;
      }
      case 'random-pick':
        add({
          kind: 'random-pick',
          title: '随机点名',
          detail: event.userId === userId ? '老师点到了你' : '',
        });
        break;
      case 'classroom-notification':
        if (Array.isArray(frame.notifications))
          frame.notifications.forEach((value, index) => {
            const item = record(value);
            const source = id(item.lessonId ?? item.lessonid ?? item.lesson_id);
            if (source && source !== this.lessonId) return;
            if (
              !text(item.content) &&
              !text(item.title) &&
              !text(item.body) &&
              !id(item.code)
            )
              return;
            this.add(
              notification(item),
              time(item) ?? at,
              id(item.id ?? item.eventId) || (key ? key + ':' + index : ''),
              now,
            );
          });
        break;
    }
  }

  extend(problemId: string, seconds: number, at: number, key: string | null) {
    this.add(
      {
        kind: 'problem',
        title: '答题延时',
        problemId,
        detail: `延长 ${seconds} 秒`,
      },
      at,
      key ?? '',
    );
  }
}
