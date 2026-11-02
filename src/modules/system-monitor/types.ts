export type HardwareKind = 'cpu' | 'gpu' | 'memory' | 'network' | 'storage' | 'motherboard';

export interface MonitorSensor {
  id: string;
  label: string;
  value: number | null;
  unit: string;
}

export interface MonitorHardware {
  id: string;
  name: string;
  kind: HardwareKind;
  load_percent: number | null;
  temperature_c: number | null;
  sensors: MonitorSensor[];
  cores: number[];
}

export interface MonitorFps {
  status: string;
  process_id: number | null;
  process_name: string | null;
  fps: number | null;
  frame_time_ms: number | null;
  message: string | null;
}

export interface MonitorSnapshot {
  sampled_at_ms: number;
  hardware: MonitorHardware[];
  issues: string[];
  collector_status: string;
  fps: MonitorFps;
}

export type DockEdge = 'free' | 'left' | 'right' | 'top' | 'bottom';

export interface MonitorWindowState {
  compact: boolean;
  pinned: boolean;
  click_through: boolean;
  dock: DockEdge;
}

export interface MonitorWindowUpdate {
  compact?: boolean;
  pinned?: boolean;
  clickThrough?: boolean;
  dock?: DockEdge;
}

export interface HistoryPoint {
  at: number;
  value: number | null;
}
