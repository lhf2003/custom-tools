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

export interface WorkbenchSnapshot {
  items: WorkbenchItem[];
  quick_note: WorkbenchQuickNote;
  focus: WorkbenchFocus;
}

/**
 * get_workbench_snapshot() 与全部写命令均返回 WorkbenchSnapshot。
 * 写命令成功后发出 workbench:changed（空载荷），供其他窗口重读。
 * workbench_add_files({ paths: string[] })
 * workbench_add_text({ text: string })
 * workbench_collect_clipboard({ id: number })
 * workbench_remove_item({ id: number })
 * workbench_set_item_pinned({ id: number, pinned: boolean })
 * workbench_relocate_file({ id: number, path: string })
 * workbench_save_note({ content: string })
 * workbench_focus_action({ action: WorkbenchFocusAction, durationSeconds?: number })
 */
