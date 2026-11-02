import { CustomSelect } from '@/modules/settings/components/CustomSelect';
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { LogicalPosition } from '@tauri-apps/api/dpi';
import {
  Activity, AlertCircle, ArrowDownToLine, ArrowUpFromLine, ChevronDown,
  Cpu, Expand, Gamepad2, Grip, HardDrive, Loader2, MemoryStick, Minimize2,
  Monitor, MousePointer2, Network, Pin, Play, RefreshCw, Square, Thermometer, X,
} from 'lucide-react';
import { chartPaths, finiteValue, formatMetric, primaryMetric, summaryLabel, summarySensors } from './metrics';
import type { DockEdge, HardwareKind, HistoryPoint, MonitorHardware, MonitorSensor } from './types';
import { useMonitor } from './useMonitor';

const KIND_LABEL: Record<HardwareKind, string> = { cpu: 'CPU', gpu: 'GPU', memory: '内存', network: '网络', storage: '磁盘', motherboard: '主板' };
const KIND_ICON = { cpu: Cpu, gpu: Monitor, memory: MemoryStick, network: Network, storage: HardDrive, motherboard: Cpu };
const ORDER: Record<HardwareKind, number> = { cpu: 0, gpu: 1, memory: 2, network: 3, storage: 4, motherboard: 5 };
const EMPTY_POINTS: HistoryPoint[] = [];

function Metric({ value, unit, large = false }: { value: number | null | undefined; unit: string; large?: boolean }) {
  const formatted = formatMetric(value, unit);
  return <span className={large ? 'sm-metric sm-metric-large' : 'sm-metric'}><strong>{formatted.value}</strong><span>{formatted.unit}</span></span>;
}

function IconButton({ label, children, onClick, pressed, disabled }: { label: string; children: ReactNode; onClick: () => void; pressed?: boolean; disabled?: boolean }) {
  return <button type="button" className="sm-icon-button" title={label} aria-label={label} aria-pressed={pressed} onClick={onClick} disabled={disabled}>{children}</button>;
}

function Sparkline({ points, percent, stale, label }: { points: HistoryPoint[]; percent: boolean; stale: boolean; label: string }) {
  const chart = chartPaths(points, percent);
  return <div className={`sm-chart ${stale ? 'is-stale' : ''}`}>
    <svg viewBox="0 0 244 58" role="img" aria-label={`${label}，最近 60 秒的实际采样${stale ? '，数据已过期' : ''}`}>
      <path className="sm-chart-grid" d="M2 4H242 M2 28H242 M2 52H242 M2 4V52 M62 4V52 M122 4V52 M182 4V52 M242 4V52" />
      <g transform="translate(2 0)">{chart.paths.map((path, index) => <path className="sm-chart-line" d={path} key={index} />)}{chart.latest && <circle cx={chart.latest[0]} cy={chart.latest[1]} r="2.5" className="sm-chart-dot" />}</g>
    </svg>
    <div className="sm-chart-labels"><span>60 秒前</span><span>{points.length ? '现在' : '等待采样'}</span></div>
  </div>;
}

function SensorRows({ sensors, stale, summaryKind }: { sensors: MonitorSensor[]; stale: boolean; summaryKind?: HardwareKind }) {
  return <dl className="sm-sensors">{sensors.map((sensor) => <div key={sensor.id}><dt title={sensor.label}>{summaryKind ? summaryLabel(sensor, summaryKind) : sensor.label}</dt><dd><Metric value={stale ? null : sensor.value} unit={sensor.unit} /></dd></div>)}</dl>;
}

function HardwareCard({ hardware, points, stale }: { hardware: MonitorHardware; points: HistoryPoint[]; stale: boolean }) {
  const Icon = KIND_ICON[hardware.kind];
  const primary = primaryMetric(hardware);
  const mainSensors = summarySensors(hardware);
  const summaryIds = new Set(mainSensors.map((sensor) => sensor.id));
  const remaining = hardware.sensors.filter((sensor) => !summaryIds.has(sensor.id));
  return <section className={`sm-hardware sm-kind-${hardware.kind}`} aria-label={`${KIND_LABEL[hardware.kind]}：${hardware.name}`}>
    <header className="sm-hardware-heading"><span className="sm-kind"><Icon size={15} /><strong>{KIND_LABEL[hardware.kind]}</strong></span><span className="sm-device-name" title={hardware.name}>{hardware.name}</span>{(hardware.kind === 'cpu' || hardware.kind === 'gpu' || finiteValue(hardware.temperature_c) !== null) && <span className="sm-temperature" aria-label="温度"><Thermometer size={13} /><Metric value={stale ? null : hardware.temperature_c} unit="°C" /></span>}</header>
    <div className="sm-hardware-overview"><div className="sm-primary"><Metric large value={stale ? null : primary.value} unit={primary.unit} /><span>{primary.label}</span></div><Sparkline points={points} percent={primary.unit === '%'} stale={stale} label={`${hardware.name} ${primary.label}`} /></div>
    {hardware.kind === 'cpu' && hardware.cores.length > 0 && <div className="sm-cores" role="img" aria-label={`${hardware.cores.length} 个处理器核心的占用率${stale ? '，数据已过期' : ''}`}>{hardware.cores.map((load, index) => <span key={index} title={`核心 ${index + 1}：${stale ? '—' : `${Math.round(load)}%`}`}><i style={{ height: `${stale ? 0 : Math.max(0, Math.min(100, load))}%` }} /></span>)}</div>}
    {mainSensors.length > 0 ? <SensorRows sensors={mainSensors} stale={stale} summaryKind={hardware.kind} /> : <p className="sm-muted-note">{hardware.sensors.length > 0 ? '详细读数可在下方展开查看' : '尚未取得可用的传感器数据'}</p>}
    {remaining.length > 0 && <details className="sm-sensor-details"><summary><span>全部传感器 <small>{hardware.sensors.length}</small></span><ChevronDown size={14} /></summary><SensorRows sensors={remaining} stale={stale} /></details>}
  </section>;
}

export function SystemMonitorApp() {
  const { snapshot, windowState, history, error, stale, transportStale, refresh, refreshWindow, updateWindow } = useMonitor();
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [processId, setProcessId] = useState('');
  const compact = windowState?.compact ?? false;
  const fps = snapshot?.fps;
  const fpsActive = fps?.status === 'running' || fps?.status === 'starting' || fps?.status === 'waiting';
  const fpsLive = fps?.status === 'running' && !transportStale;
  const hardware = [...(snapshot?.hardware ?? [])].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  const collectorStarting = !snapshot || snapshot.collector_status === 'starting';
  const collectorFailed = snapshot?.collector_status === 'error';
  const live = !stale && snapshot?.collector_status === 'running';
  const status = collectorStarting ? '正在连接' : collectorFailed ? '采集异常' : snapshot?.collector_status === 'stopped' ? '已停止采集' : !live ? '等待新数据' : '实时监测';

  const run = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try { await action(); }
    catch (reason) { setActionError(String(reason)); }
    finally { setBusy(false); }
  }, []);

  const hide = useCallback(() => run(() => invoke('hide_system_monitor')), [run]);
  const retry = () => run(async () => {
    await invoke('retry_system_monitor');
    await Promise.all([refresh(), refreshWindow()]);
  });
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && !event.isComposing && event.key === 'Escape') {
        event.preventDefault();
        void hide();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [hide]);

  const drag = () => { void run(() => getCurrentWebviewWindow().startDragging()); };
  const moveByKeyboard = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const direction: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const delta = direction[event.key];
    if (!delta || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void run(async () => {
      const current = getCurrentWebviewWindow();
      await updateWindow({ dock: 'free' });
      const scale = await current.scaleFactor();
      const position = (await current.outerPosition()).toLogical(scale);
      const step = event.shiftKey ? 40 : 10;
      await current.setPosition(new LogicalPosition(position.x + delta[0] * step, position.y + delta[1] * step));
    });
  };

  const startFps = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = processId.trim();
    const pid = trimmed ? Number(trimmed) : null;
    if (trimmed && (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(pid) || pid === null || pid < 1 || pid > 4294967295)) {
      setActionError('请输入有效的进程 PID，或留空自动捕获。');
      return;
    }
    void run(async () => { await invoke('start_system_monitor_fps', { processId: pid }); await refresh(); });
  };

  return <div className={`sm-shell ${compact ? 'is-compact' : ''} ${windowState?.click_through ? 'is-click-through' : ''}`}>
    <header className="sm-toolbar">
      <button className="sm-drag-handle" title="拖动窗口；聚焦后按方向键移动，Shift 加速" aria-label="移动监控窗口，使用鼠标拖动或键盘方向键" onMouseDown={(event) => { if (event.button === 0) drag(); }} onKeyDown={moveByKeyboard}><Grip size={15} /></button>
      <div className="sm-title"><Activity size={17} /><h1>系统监控</h1></div>
      <div className="sm-window-actions">
        <IconButton label={compact ? '展开监控面板' : '切换紧凑悬浮'} disabled={busy || !windowState} onClick={() => { void run(() => updateWindow({ compact: !compact })); }}>{compact ? <Expand size={15} /> : <Minimize2 size={15} />}</IconButton>
        <IconButton label={windowState?.pinned ? '取消窗口置顶' : '保持窗口置顶'} pressed={windowState?.pinned} disabled={busy || !windowState} onClick={() => { void run(() => updateWindow({ pinned: !windowState?.pinned })); }}><Pin size={15} /></IconButton>
        <IconButton label="关闭系统监控" onClick={() => { void hide(); }}><X size={16} /></IconButton>
      </div>
    </header>

    <div className="sm-state-bar"><span className={`sm-status ${live ? 'is-live' : ''}`} role="status"><i />{status}</span>{!compact && <div className="sm-dock"><span>停靠</span><CustomSelect id="sm-dock-edge" ariaLabel="屏幕边缘停靠位置" placeholder="屏幕边缘停靠位置" className="w-28" disabled={busy || !windowState} value={windowState?.dock ?? 'free'} onChange={(value) => { void run(() => updateWindow({ dock: value as DockEdge })); }} options={[{value:'free',label:'自由放置'},{value:'left',label:'屏幕左侧'},{value:'right',label:'屏幕右侧'},{value:'top',label:'屏幕顶部'},{value:'bottom',label:'屏幕底部'}]} /></div>}<button className="sm-retry" title="重新读取状态" aria-label="重新读取监控状态" disabled={busy} onClick={() => { void retry(); }}><RefreshCw size={12} /></button></div>

    {(actionError || error) && <div className="sm-error" role="alert"><AlertCircle size={15} /><span>{actionError || error}</span></div>}

    {compact ? <main className="sm-compact-content" aria-label="游戏监控悬浮">
      <div className="sm-compact-metrics">{(['cpu', 'gpu', 'memory'] as const).map((kind) => {
        const devices = hardware.filter((device) => device.kind === kind);
        const device = kind === 'gpu' ? devices.reduce<MonitorHardware | undefined>((selected, item) => !selected || (item.load_percent ?? -1) > (selected.load_percent ?? -1) ? item : selected, undefined) : devices[0];
        return <div className={`sm-compact-metric sm-kind-${kind}`} key={kind} title={device?.name ?? '未发现设备'}><span>{KIND_LABEL[kind]}</span><Metric value={live ? device?.load_percent : null} unit="%" /><small>{device?.temperature_c !== null && device?.temperature_c !== undefined ? <Metric value={live ? device.temperature_c : null} unit="°C" /> : kind === 'memory' ? '使用率' : '占用率'}</small></div>;
      })}<div className="sm-compact-metric sm-kind-fps"><span>FPS</span><Metric value={fpsLive ? fps?.fps : null} unit="" /><small>{fpsLive ? '提交帧率' : fpsActive ? '等待新数据' : '未采集'}</small></div></div>
      <div className="sm-compact-footer"><span title={fps?.process_name ?? ''}>{fps?.process_name || (live ? '实时硬件数据' : status)}</span><button className="sm-text-button" disabled={busy || !windowState} onClick={() => { void run(() => updateWindow({ compact: false })); }}>展开设置 <Expand size={12} /></button></div>
      {windowState?.click_through && <p className="sm-muted-note">鼠标穿透中 · 从工作台重新打开可恢复操作</p>}
    </main> : <main className="sm-content">
      {hardware.length === 0 && <div className="sm-empty" role="status">{collectorStarting ? <Loader2 size={25} className="sm-spinner" /> : <Cpu size={28} strokeWidth={1.3} />}<strong>{collectorStarting ? '正在读取硬件信息' : '尚未取得硬件数据'}</strong><p>{collectorStarting ? '首次连接需要几秒钟，传感器就绪后自动显示。' : '检查采集组件状态后，重新读取监控数据。'}</p>{!collectorStarting && <button className="sm-button" onClick={() => { void retry(); }} disabled={busy}><RefreshCw size={13} />重新读取</button>}</div>}
      {hardware.map((device) => <HardwareCard key={device.id} hardware={device} points={history[device.id] ?? EMPTY_POINTS} stale={!live} />)}

      <section className="sm-fps-section" aria-label="游戏帧率">
        <div className="sm-section-heading"><span><Gamepad2 size={16} /><h2>游戏帧率</h2></span><small>PresentMon</small></div>
        <div className="sm-fps-readings"><div><Metric large value={fpsLive ? fps?.fps : null} unit="FPS" /><span>提交帧率</span></div><div><Metric value={fpsLive ? fps?.frame_time_ms : null} unit="ms" /><span>帧间隔</span></div></div>
        <p className="sm-fps-process" title={fps?.process_name ?? ''}>{fps?.process_name ? `${fps.process_name}${fps.process_id ? ` · PID ${fps.process_id}` : ''}` : fpsActive ? '等待应用产生呈现事件…' : '选择游戏进程，或跟随前台应用'}</p>
        <form className="sm-fps-controls" onSubmit={startFps}><label htmlFor="sm-process-id"><span>进程 PID</span><input id="sm-process-id" inputMode="numeric" pattern="[0-9]*" value={processId} maxLength={10} placeholder="留空跟随前台应用" disabled={busy || fpsActive} onChange={(event) => setProcessId(event.target.value)} /></label>{fpsActive ? <button type="button" className="sm-button" disabled={busy} onClick={() => { void run(async () => { await invoke('stop_system_monitor_fps'); await refresh(); }); }}><Square size={12} />停止</button> : <button type="submit" className="sm-button primary" disabled={busy}><Play size={12} />开始</button>}</form>
        {fps?.message && <p className={`sm-fps-message ${fps.status === 'error' ? 'is-error' : ''}`} role="status">{fps.message}</p>}
        <div className="sm-overlay-actions"><button className="sm-text-button" disabled={busy || !windowState} onClick={() => { void run(() => updateWindow({ compact: true, pinned: true })); }}><Minimize2 size={13} />紧凑悬浮</button><button className="sm-text-button" disabled={busy || !windowState} aria-pressed={windowState?.click_through} onClick={() => { void run(() => updateWindow({ clickThrough: !windowState?.click_through })); }}><MousePointer2 size={13} />{windowState?.click_through ? '关闭鼠标穿透' : '开启鼠标穿透'}</button></div>
        <p className="sm-muted-note">PID 留空时跟随前台应用，点击监控窗保留原目标。悬浮适用于窗口化和无边框全屏；开启穿透后，从工作台重新打开监控可恢复操作。</p>
      </section>

      {(snapshot?.issues.length ?? 0) > 0 && <details className="sm-issues"><summary><AlertCircle size={14} /><span>采集状态与可用性</span><small>{snapshot?.issues.length}</small><ChevronDown size={14} /></summary><ul>{snapshot?.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul></details>}
      <p className="sm-bottom-note">每秒采样 · 本机处理<br />温度、功耗与风扇取决于硬件支持和访问权限，无法读取时显示 —。</p>
    </main>}
    {!compact && <footer className="sm-footer"><span><ArrowDownToLine size={12} />仅采集，不更改硬件设置</span><span><ArrowUpFromLine size={12} />拖到屏幕边缘可停靠</span></footer>}
  </div>;
}
