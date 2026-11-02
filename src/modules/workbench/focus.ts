import type { WorkbenchFocus } from './types';

export function remainingFocusSeconds(focus: WorkbenchFocus | undefined, now: number): number {
  if (!focus) return 0;
  return focus.status === 'running' && focus.deadline_at !== null
    ? Math.max(0, Math.ceil(focus.deadline_at - now / 1000))
    : focus.remaining_seconds;
}

export function formatFocusTime(seconds: number): string {
  const bounded = Math.max(0, Math.floor(seconds));
  return `${Math.floor(bounded / 60).toString().padStart(2, '0')}:${(bounded % 60).toString().padStart(2, '0')}`;
}
