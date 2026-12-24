// Repeated navigation is meaningful (page 1 -> 2 -> 1). Time extensions
// need per-question replay handling, including across a socket reconnect.
export function isDuplicateMessage(seen: Set<string>, value: unknown): boolean {
  const frame = value as Record<string, unknown> | null;
  const op = String(frame?.op ?? frame?.type ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const explicit = frame?.eventId ?? frame?.messageId;
  if (['hello', 'extendtime', 'callpaused', 'notification'].includes(op))
    return false;
  const display = [
    'showpresentation',
    'slide',
    'slidenav',
    'showfinished',
  ].includes(op);
  if (display && explicit == null) return false;
  const id = explicit ?? frame?.id;
  const key =
    op +
    ':' +
    (typeof id === 'string' || typeof id === 'number'
      ? String(id)
      : JSON.stringify(value));
  if (seen.has(key)) return true;
  seen.add(key);
  return false;
}
