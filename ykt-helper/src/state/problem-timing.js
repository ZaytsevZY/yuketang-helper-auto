import { TimeExtensions } from '../core/live-classroom.js';

export function deadlineFromLimit(startTime, limit) {
  const start = Number(startTime);
  const seconds = Number(limit);
  if (!Number.isFinite(start) || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  return start + seconds * 1000;
}

export function isDeadlineReached(endTime, now = Date.now()) {
  return Number.isFinite(endTime) && now >= endTime;
}

export function remainingSeconds(endTime, now = Date.now()) {
  return Number.isFinite(endTime)
    ? Math.max(0, Math.floor((endTime - now) / 1000))
    : null;
}

export function extendProblemTime(statuses, lessonId, event, now = Date.now()) {
  const matches = [...statuses].filter(([id, state]) =>
    state.lessonId === lessonId && Number.isFinite(state.endTime) &&
    (event.problemId !== null ? String(id) === event.problemId : !state.done && state.endTime > now));
  if (matches.length !== 1) return false;
  const [, state] = matches[0];
  state.extensions ??= new TimeExtensions();
  const next = state.extensions.extend(event, Number(state.startTime), state.endTime, now);
  if (next === state.endTime) return false;
  state.endTime = next;
  return true;
}
