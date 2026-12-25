import { isBrowserEnvironment, type BrowserEnvironment } from './browser.js';

/** Stable IDs are also the allowlist for trusted local panel routes. */
export const ToolPanelIds = [
  'tools',
  'classroom',
  'assignments',
  'courses',
  'problems',
  'ai',
  'courseware',
  'profiles',
  'settings',
  'simulator',
  'diagnostics',
  'network',
] as const;
export type ToolPanelId = (typeof ToolPanelIds)[number];
export type WorkspacePage = Exclude<ToolPanelId, 'tools' | 'network'>;
export interface PanelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface ToolPanelState {
  id: ToolPanelId;
  bounds: PanelBounds;
  visible: boolean;
  maximized: boolean;
  focused: boolean;
  error: string | null;
  navigationId?: number;
}
export type PanelNavigation = { environment: BrowserEnvironment } & (
  | {
      kind: 'problem';
      lessonId: string;
      problemId: string;
      origin?: 'classroom';
    }
  | {
      kind: 'answer';
      lessonId: string;
      problemId: string;
      draft: string;
      proposalId: string;
    }
  | {
      kind: 'slide';
      lessonId: string;
      presentationId: string;
      slideId: string;
      origin?: 'classroom';
    }
  | {
      kind: 'slides';
      lessonId: string;
      presentationId: string;
      slideIds: string[];
    }
  | {
      kind: 'assignment';
      title: string;
      text: string;
      hasEncryptedText: boolean;
    }
);

function validNavigation(id: ToolPanelId, value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const route = value as Record<string, unknown>;
  if (!isBrowserEnvironment(route.environment)) return false;
  if (
    route.origin !== undefined &&
    (route.origin !== 'classroom' ||
      (id !== 'problems' && id !== 'courseware') ||
      (route.kind !== 'slide' && route.kind !== 'problem'))
  )
    return false;
  if (route.kind === 'assignment')
    return (
      id === 'ai' &&
      typeof route.title === 'string' &&
      typeof route.text === 'string' &&
      typeof route.hasEncryptedText === 'boolean'
    );
  if (typeof route.lessonId !== 'string' || !route.lessonId) return false;
  switch (route.kind) {
    case 'problem':
      return (
        (id === 'ai' || id === 'problems') &&
        typeof route.problemId === 'string' &&
        !!route.problemId
      );
    case 'answer':
      return (
        id === 'problems' &&
        typeof route.problemId === 'string' &&
        !!route.problemId &&
        typeof route.draft === 'string' &&
        typeof route.proposalId === 'string'
      );
    case 'slide':
      return (
        id === 'courseware' &&
        typeof route.presentationId === 'string' &&
        !!route.presentationId &&
        typeof route.slideId === 'string' &&
        !!route.slideId
      );
    case 'slides':
      return (
        id === 'ai' &&
        typeof route.presentationId === 'string' &&
        !!route.presentationId &&
        Array.isArray(route.slideIds) &&
        route.slideIds.length > 0 &&
        route.slideIds.every((item) => typeof item === 'string' && !!item) &&
        new Set(route.slideIds).size === route.slideIds.length
      );
    default:
      return false;
  }
}
export type ToolPanelAction =
  | { action: 'open'; id: ToolPanelId; navigation?: PanelNavigation }
  | {
      action: 'close' | 'focus' | 'maximize' | 'reset';
      id: ToolPanelId;
    }
  | { action: 'bounds'; id: ToolPanelId; bounds: PanelBounds }
  | { action: 'arrange' }
  | { action: 'hide-all' };
export function isToolPanelId(value: unknown): value is ToolPanelId {
  return (
    typeof value === 'string' &&
    (ToolPanelIds as readonly string[]).includes(value)
  );
}
export function isToolPanelAction(value: unknown): value is ToolPanelAction {
  if (!value || typeof value !== 'object') return false;
  const input = value as Record<string, unknown>;
  if (input.action === 'arrange' || input.action === 'hide-all') return true;
  if (!isToolPanelId(input.id)) return false;
  if (input.action === 'open')
    return (
      input.navigation === undefined ||
      validNavigation(input.id, input.navigation)
    );
  if (input.action === 'bounds') {
    if (!input.bounds || typeof input.bounds !== 'object') return false;
    const bounds = input.bounds as Record<string, unknown>;
    return (
      ['x', 'y', 'width', 'height'].every(
        (key) =>
          Number.isSafeInteger(bounds[key]) &&
          Math.abs(bounds[key] as number) <= 100_000,
      ) &&
      (bounds.width as number) > 0 &&
      (bounds.height as number) > 0
    );
  }
  return (
    typeof input.action === 'string' &&
    ['close', 'focus', 'maximize', 'reset'].includes(input.action)
  );
}
