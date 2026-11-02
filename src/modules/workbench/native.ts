export interface ResidentStatus {
  enabled: boolean;
  available: boolean;
  reason: string | null;
  edge: 'top' | 'bottom' | null;
  density: 'full' | 'compact' | 'icon';
  scale_factor: number;
  bounds: { x: number; y: number; width: number; height: number } | null;
  taskbar_bounds: { x: number; y: number; width: number; height: number } | null;
}

export interface WorkbenchWindowState {
  visible: boolean;
  pinned: boolean;
}
