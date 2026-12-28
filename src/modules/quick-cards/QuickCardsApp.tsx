import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertCircle, ArrowUpRight, Check, CheckCheck, ChevronDown, ChevronUp, Cpu, LayoutGrid,
  ListTodo, Loader2, MemoryStick, Monitor, Pause, Play, RotateCcw, Settings2, Timer,
} from 'lucide-react';
import { useNativeQuery } from '@/hooks/useNativeQuery';
import { finiteValue, formatMetric } from '@/modules/system-monitor/metrics';
import type { MonitorHardware, MonitorSnapshot } from '@/modules/system-monitor/types';
import { formatFocusTime, remainingFocusSeconds } from '@/modules/workbench/focus';
import type { WorkbenchFocus } from '@/modules/workbench/types';
import type { QuickCardId, QuickCardsSettings } from './types';
import { useQuickCardsMotion } from './useQuickCardsMotion';

interface Memo {
  id: number;
  content: string;
  status: 'pending' | 'done' | 'dismissed';
}

type HardwareCardId = Extract<QuickCardId, 'cpu' | 'gpu' | 'memory'>;
const HARDWARE = {
  cpu: { label: 'CPU', icon: Cpu },
  gpu: { label: 'GPU', icon: Monitor },
  memory: { label: '内存', icon: MemoryStick },
};

function Ring({ value, label }: { value: number | null; label: string }) {
  const percentage = finiteValue(value);
  const displayed = formatMetric(percentage, '%');
  return <div className="qc-ring" role="img" aria-label={`${label}：${percentage === null ? '暂无读数' : `${displayed.value}%`}`}>
    <svg viewBox="0 0 88 88" aria-hidden="true">
      <circle className="qc-ring-track" cx="44" cy="44" r="36" />
      {percentage !== null && <circle className="qc-ring-value" cx="44" cy="44" r="36" pathLength="100" strokeDasharray={`${Math.min(100, Math.max(0, percentage))} 100`} transform="rotate(-90 44 44)" />}
    </svg>
    <span aria-hidden="true"><strong>{displayed.value}</strong>{percentage !== null && <small>%</small>}</span>
  </div>;
}

function hardwareDetail(device: MonitorHardware, live: boolean): string {
  if (!live) return '等待新数据';
  if (device.kind === 'memory') {
    const used = device.sensors.find((sensor) => ['Memory Used', '已用内存'].includes(sensor.label));
    const total = device.sensors.find((sensor) => ['Memory Total', '内存总量'].includes(sensor.label));
    if (used && total && finiteValue(used.value) !== null && finiteValue(total.value) !== null) {
      const usedText = formatMetric(used.value, used.unit);
      const totalText = formatMetric(total.value, total.unit);
      return `${usedText.value} ${usedText.unit} / ${totalText.value} ${totalText.unit}`;
    }
    return '内存使用率';
  }
  const temperature = finiteValue(device.temperature_c);
  return temperature === null ? '实时占用率' : `${formatMetric(temperature, '°C').value} °C`;
}

function HardwareCard({ kind, snapshot, live, error, onOpen }: {
  kind: HardwareCardId;
  snapshot: MonitorSnapshot | null;
  live: boolean;
  error: string | null;
  onOpen: () => void;
}) {
  const { label, icon: Icon } = HARDWARE[kind];
  const devices = snapshot?.hardware.filter((device) => device.kind === kind) ?? [];
  const status = error || snapshot?.collector_status === 'error' ? '采集暂不可用'
    : !snapshot || snapshot.collector_status === 'starting' ? '正在读取…'
      : !live ? '等待新数据'
        : !devices.length ? `未取得${label}读数` : null;

  return <section className={`qc-card qc-hardware qc-${kind}`} aria-label={`${label}监控`}>
    <header className="qc-card-heading"><h2><Icon size={14} />{label}</h2><button className="qc-icon-button qc-small-button" title="打开系统监控" aria-label={`打开${label}详细监控`} onClick={onOpen}><ArrowUpRight size={14} /></button></header>
    {devices.length <= 1 ? <>
      <Ring value={live ? devices[0]?.load_percent ?? null : null} label={`${label}使用率`} />
      <p className="qc-device-name" title={devices[0]?.name}>{devices[0]?.name ?? label}</p>
      <p className="qc-detail" title={status ?? undefined}>{status ?? hardwareDetail(devices[0], live)}</p>
    </> : (
      // The scroll region needs keyboard focus so every installed GPU remains reachable.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      <div className="qc-device-list" role="region" tabIndex={0} aria-label={`${label}设备读数`}>
      {devices.map((device) => {
        const value = live ? finiteValue(device.load_percent) : null;
        return <div className="qc-device" key={device.id}>
          <div className="qc-device-row"><span title={device.name}>{device.name}</span><strong>{value === null ? '—' : `${formatMetric(value, '%').value}%`}</strong></div>
          <div className="qc-meter" aria-hidden="true">{value !== null && <i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />}</div>
          <p className="qc-detail">{status ?? hardwareDetail(device, live)}</p>
        </div>;
      })}
      </div>
    )}
  </section>;
}

function FocusCard({ focus, now, error, busy, onAction }: {
  focus: WorkbenchFocus | undefined;
  now: number;
  error: string | null;
  busy: boolean;
  onAction: (action: 'start' | 'pause' | 'resume' | 'reset') => void;
}) {
  const seconds = remainingFocusSeconds(focus, now);
  const running = focus?.status === 'running' && seconds > 0;
  const completed = focus?.status === 'completed' || (focus?.status === 'running' && seconds === 0);
  const paused = focus?.status === 'paused';
  const action = running ? 'pause' : paused ? 'resume' : 'start';
  const actionLabel = running ? '暂停专注' : paused ? '继续专注' : completed ? '再来一段' : '开始专注';
  const state = error ? '读取失败' : !focus ? '正在读取…' : running ? '专注中' : paused ? '已暂停' : completed ? '已完成' : '准备就绪';
  return <section className="qc-card qc-focus" aria-label="专注计时">
    <header className="qc-card-heading"><h2><Timer size={14} />专注</h2><span className="qc-focus-state">{state}</span></header>
    <div className="qc-focus-time" aria-label={`剩余时间 ${focus && !error ? formatFocusTime(seconds) : '未取得'}`}>{focus && !error ? formatFocusTime(seconds) : '—:—'}</div>
    <p className="qc-focus-hint">{running ? '留给眼前这一件事' : completed ? '起身休息一下' : paused ? '准备好，再继续' : '从这一刻开始'}</p>
    <div className="qc-focus-actions"><button className="qc-focus-toggle" aria-label={actionLabel} disabled={busy || !focus || !!error} onClick={() => onAction(action)}>{running ? <Pause size={14} /> : <Play size={14} />}<span>{actionLabel}</span></button><button className="qc-icon-button" title="重置专注计时" aria-label="重置专注计时" disabled={busy || !focus || !!error} onClick={() => onAction('reset')}><RotateCcw size={14} /></button></div>
  </section>;
}

export function QuickCardsApp() {
  const { shellRef, canvasRef, iconAnchorRef, motion, error: motionError } = useQuickCardsMotion();
  const windowState = useNativeQuery<{ visible: boolean }>('get_quick_cards_window_state', {}, 'quick-cards:window-state');
  const visible = windowState.data?.visible ?? !!windowState.error;
  const settings = useNativeQuery<QuickCardsSettings>('get_quick_cards_settings', {}, 'quick-cards:settings-changed', visible);
  const enabled = settings.data?.filter((card) => card.enabled) ?? [];
  const timerState = useNativeQuery<WorkbenchFocus>('get_workbench_focus', {}, 'workbench:focus-changed',
    visible && enabled.some(({ id }) => id === 'focus'));
  const memos = useNativeQuery<Memo[]>('list_memos', { limit: 200 }, 'memo:changed',
    visible && enabled.some(({ id }) => id === 'todo'));
  const monitor = useNativeQuery<MonitorSnapshot>('get_system_monitor_snapshot', {}, 'system-monitor:update',
    visible && enabled.some(({ id }) => ['cpu', 'gpu', 'memory'].includes(id)));
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const operation = useRef(false);
  const { refresh: refreshFocus } = timerState;
  const { refresh: refreshMemos } = memos;
  const pending = memos.data?.filter((memo) => memo.status === 'pending') ?? [];
  const focus = timerState.data ?? undefined;
  const seconds = remainingFocusSeconds(focus, now);
  const live = !monitor.error && monitor.data?.collector_status === 'running'
    && monitor.data.sampled_at_ms > 0 && Math.abs(now - monitor.data.sampled_at_ms) <= 5000;

  const run = useCallback(async (action: () => Promise<unknown>) => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setActionError(null);
    try { await action(); }
    catch (reason) { setActionError(String(reason)); }
    finally { operation.current = false; setBusy(false); }
  }, []);

  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible]);

  useEffect(() => {
    if (visible && focus?.status === 'running' && seconds === 0) void refreshFocus();
  }, [visible, focus?.status, seconds, refreshFocus]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || operation.current) return;
      event.preventDefault();
      void run(() => invoke('hide_quick_cards'));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [run]);

  const error = actionError ?? motionError ?? windowState.error ?? settings.error;
  const openWorkbench = () => { void run(() => invoke('show_workbench')); };
  const openSettings = () => { void run(() => invoke('workbench_open_main_view', { view: 'settings' })); };
  const openMonitor = () => { void run(() => invoke('show_system_monitor')); };
  const morphing = motion?.phase === 'opening' || motion?.phase === 'closing';
  const reverseMotion = () => {
    // The morphing HWND covers the taskbar trigger, so this surface relays its click.
    // Do not serialize animation requests behind a pending card mutation.
    if (motion?.phase === 'opening') {
      void invoke('hide_quick_cards').catch((reason) => setActionError(String(reason)));
    } else if (motion?.phase === 'closing') {
      void invoke('show_quick_cards').catch((reason) => setActionError(String(reason)));
    }
  };

  return <main ref={shellRef} className="qc-shell" aria-busy={busy} data-edge={motion?.edge ?? 'bottom'} data-motion-phase={motion?.phase ?? 'closed'}>
    <svg className="qc-motion-icon" viewBox="0 0 15 15" width="15" height="15" fill="none" stroke="currentColor" aria-hidden="true" focusable="false">
      <rect x=".5" y=".5" width="5" height="5" rx="1" /><rect x="9.5" y=".5" width="5" height="5" rx="1" />
      <rect x=".5" y="9.5" width="5" height="5" rx="1" /><rect x="9.5" y="9.5" width="5" height="5" rx="1" />
    </svg>
    <button type="button" className="qc-capsule-caption" aria-label={motion?.phase === 'closing' ? '重新展开快捷卡片' : '取消展开快捷卡片'} aria-hidden={!morphing} disabled={!morphing} tabIndex={morphing ? 0 : -1} onClick={reverseMotion}><span className="qc-caption-label">{motion?.caption ?? '快速卡片'}</span>{motion?.edge === 'top' ? <ChevronDown size={13} /> : <ChevronUp size={13} />}</button>
    <div ref={canvasRef} className="qc-canvas">
    <header className="qc-toolbar"><h1><span ref={iconAnchorRef} className="qc-toolbar-icon-anchor" aria-hidden="true" />速览</h1><div className="qc-toolbar-actions"><button className="qc-text-button" onClick={openWorkbench}>工作台<ArrowUpRight size={13} /></button><button className="qc-icon-button" title="卡片排列与显示设置" aria-label="卡片排列与显示设置" onClick={openSettings}><Settings2 size={15} /></button><button className="qc-icon-button" title="收起 · Esc" aria-label="收起快捷卡片" disabled={busy} onClick={() => { void run(() => invoke('hide_quick_cards')); }}>{motion?.edge === 'top' ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</button></div></header>
    <div className="qc-cards" aria-label="快捷卡片">
      {!settings.data ? <div className="qc-empty" role="status">{settings.error ? <><AlertCircle size={20} /><span>卡片设置加载失败</span><button className="qc-text-button" onClick={() => { void settings.refresh(); }}>重试</button></> : <><Loader2 className="qc-spinner" size={20} /><span>正在读取卡片…</span></>}</div>
        : !enabled.length ? <div className="qc-empty"><LayoutGrid size={22} /><span>选择你想快速看到的信息</span><button className="qc-text-button" onClick={openSettings}>添加卡片<ArrowUpRight size={13} /></button></div>
          : enabled.map(({ id }) => {
            if (id === 'cpu' || id === 'gpu' || id === 'memory') return <HardwareCard key={id} kind={id} snapshot={monitor.data} live={live} error={monitor.error} onOpen={openMonitor} />;
            if (id === 'focus') return <FocusCard key={id} focus={focus} now={now} error={timerState.error} busy={busy} onAction={(action) => { void run(() => invoke('workbench_focus_action', { action })); }} />;
            return <section key={id} className="qc-card qc-todos" aria-label="待办事项">
              <header className="qc-card-heading"><h2><ListTodo size={14} />待办</h2><span className="qc-count">{memos.data && !memos.error ? pending.length : '—'}</span></header>
              {memos.error ? <div className="qc-card-empty"><AlertCircle size={18} /><span>暂时无法读取</span><button className="qc-text-button" onClick={() => { void refreshMemos(); }}>重试</button></div>
                : !memos.data ? <div className="qc-card-empty" role="status"><span>正在读取…</span></div>
                  : !pending.length ? <div className="qc-card-empty"><CheckCheck size={23} /><span>待办都处理好了</span></div>
                    : <ul className="qc-todo-list">{pending.slice(0, 3).map((memo) => <li key={memo.id}><button className="qc-todo-check" disabled={busy} aria-label={`完成待办：${memo.content}`} onClick={() => { void run(() => invoke('set_memo_status', { id: memo.id, status: 'done' })); }}><Check size={12} /></button><span title={memo.content}>{memo.content}</span></li>)}</ul>}
              <button className="qc-todo-more qc-text-button" onClick={openWorkbench}>{pending.length > 3 ? `查看全部 ${pending.length} 项` : '打开待办'}<ArrowUpRight size={12} /></button>
            </section>;
          })}
    </div>
    <footer className={`qc-footer${error ? ' qc-error' : ''}`}>{error ? <span role="alert" title={error}><AlertCircle size={12} />{error}</span> : <span>{enabled.some((card) => ['cpu', 'gpu', 'memory'].includes(card.id)) ? live ? '实时更新' : monitor.error || monitor.data?.collector_status === 'error' ? '监控暂不可用，可打开系统监控重试' : '正在等待监控读数' : '随时查看，继续手上的事'}</span>}</footer>
    </div>
  </main>;
}
