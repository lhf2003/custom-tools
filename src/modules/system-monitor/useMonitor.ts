import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { HistoryPoint, MonitorSnapshot, MonitorWindowState, MonitorWindowUpdate } from './types';
import { primaryMetric } from './metrics';

export function useMonitor() {
  const [snapshot, setSnapshot] = useState<MonitorSnapshot | null>(null);
  const [windowState, setWindowState] = useState<MonitorWindowState | null>(null);
  const [history, setHistory] = useState<Record<string, HistoryPoint[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [windowError, setWindowError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const [receivedAt, setReceivedAt] = useState(0);
  const active = useRef(false);
  const generation = useRef(0);
  const lastSample = useRef(0);
  const pending = useRef<number | null>(null);
  const queued = useRef(false);

  const refresh = useCallback(async () => {
    if (!active.current) return;
    const current = generation.current;
    if (pending.current === current) { queued.current = true; return; }
    pending.current = current;
    try {
      do {
        queued.current = false;
        const next = await invoke<MonitorSnapshot>('get_system_monitor_snapshot');
        if (!active.current || generation.current !== current) return;
        setSnapshot(next);
        setReceivedAt(Date.now());
        setError(null);
        if (next.sampled_at_ms > 0 && next.sampled_at_ms !== lastSample.current) {
          const restarted = next.sampled_at_ms < lastSample.current;
          lastSample.current = next.sampled_at_ms;
          setHistory((previous) => Object.fromEntries(next.hardware.map((device) => [device.id, [
            ...(restarted ? [] : previous[device.id] ?? []),
            { at: next.sampled_at_ms, value: primaryMetric(device).value },
          ].slice(-60)])));
        }
      } while (queued.current && active.current);
    } catch (reason) {
      if (active.current && generation.current === current) setError(String(reason));
    } finally { if (pending.current === current) pending.current = null; }
  }, []);

  const refreshWindow = useCallback(async () => {
    const current = generation.current;
    try {
      const state = await invoke<MonitorWindowState>('get_system_monitor_window_state');
      if (active.current && generation.current === current) { setWindowState(state); setWindowError(null); }
    } catch (reason) { if (active.current && generation.current === current) setWindowError(String(reason)); }
  }, []);

  const updateWindow = useCallback(async (update: MonitorWindowUpdate) => {
    const current = generation.current;
    const state = await invoke<MonitorWindowState>('set_system_monitor_window', update as Record<string, unknown>);
    if (active.current && generation.current === current) setWindowState(state);
  }, []);

  useEffect(() => {
    active.current = true;
    generation.current += 1;
    let disposed = false;
    setConnectionError(null);
    const removeListeners: (() => void)[] = [];
    void Promise.allSettled([
      listen('system-monitor:update', () => { if (!disposed) void refresh(); }),
      listen('system-monitor:window-state', () => { if (!disposed) void refreshWindow(); }),
    ].map(async (subscription) => {
      const unlisten = await subscription;
      if (disposed) unlisten(); else removeListeners.push(unlisten);
    })).then(async (subscriptions) => {
      if (disposed) return;
      const failed = subscriptions.find((subscription) => subscription.status === 'rejected');
      if (failed?.status === 'rejected') setConnectionError(`实时更新连接失败：${String(failed.reason)}`);
      await Promise.all([refresh(), refreshWindow()]);
      if (!disposed) await invoke('system_monitor_ready');
    }).catch((reason) => { if (!disposed) setConnectionError(String(reason)); });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      disposed = true;
      active.current = false;
      clearInterval(timer);
      removeListeners.forEach((remove) => remove());
    };
  }, [refresh, refreshWindow]);

  const stale = !snapshot || snapshot.sampled_at_ms <= 0 || Math.abs(now - snapshot.sampled_at_ms) > 5000;
  const transportStale = receivedAt <= 0 || Math.abs(now - receivedAt) > 5000;
  return { snapshot, windowState, history, error: error ?? windowError ?? connectionError, stale, transportStale, refresh, refreshWindow, updateWindow };
}
