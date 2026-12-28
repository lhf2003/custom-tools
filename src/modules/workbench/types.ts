/** 工作台真实持久数据；所有时间均为 UTC Unix 秒。 */
export interface WorkbenchItem {
  id: number;
  kind: 'file' | 'text' | 'image';
  title: string;
  text: string | null;
  path: string | null;
  is_pinned: boolean;
  is_missing: boolean;
  created_at: number;
  updated_at: number;
}

export interface WorkbenchQuickNote {
  content: string;
  updated_at: number;
}

export type WorkbenchFocusStatus = 'idle' | 'running' | 'paused' | 'completed';
export type WorkbenchFocusAction = 'start' | 'pause' | 'resume' | 'reset';

export interface WorkbenchFocus {
  status: WorkbenchFocusStatus;
  duration_seconds: number;
  deadline_at: number | null;
  remaining_seconds: number;
  updated_at: number;
}
