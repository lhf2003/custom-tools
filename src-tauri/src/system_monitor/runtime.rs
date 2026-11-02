use super::fps::{hidden, stderr_reader, terminate_child, FpsSession};
use super::types::{FpsSnapshot, HardwareSample, Snapshot};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub struct MonitorRuntime {
    snapshot: Arc<Mutex<Snapshot>>,
    commands: mpsc::Sender<WorkerCommand>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

enum WorkerCommand {
    Visible(Consumer, bool),
    Retry,
    StartFps(Option<u32>),
    StopFps,
    Shutdown,
}

#[derive(Clone, Copy)]
enum Consumer {
    Monitor,
    QuickCards,
}

/// Both surfaces share hardware collection; only the full monitor owns FPS.
#[derive(Default)]
struct CollectionDemand {
    monitor: bool,
    quick_cards: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
struct DemandChange {
    hardware: Option<bool>,
    stop_fps: bool,
}

impl CollectionDemand {
    fn hardware_active(&self) -> bool {
        self.monitor || self.quick_cards
    }

    fn set_visible(&mut self, consumer: Consumer, visible: bool) -> DemandChange {
        let was_active = self.hardware_active();
        let monitor_was_visible = self.monitor;
        match consumer {
            Consumer::Monitor => self.monitor = visible,
            Consumer::QuickCards => self.quick_cards = visible,
        }
        let active = self.hardware_active();
        DemandChange {
            hardware: (active != was_active).then_some(active),
            stop_fps: monitor_was_visible && !self.monitor,
        }
    }
}

pub fn init(app: &AppHandle) {
    let snapshot = Arc::new(Mutex::new(Snapshot::default()));
    let (commands, receiver) = mpsc::channel();
    let shared = snapshot.clone();
    let handle = app.clone();
    let worker = std::thread::Builder::new()
        .name("system-monitor".into())
        .spawn(move || Worker::new(handle, shared).run(receiver));
    let worker = match worker {
        Ok(worker) => Some(worker),
        Err(error) => {
            log::error!("Could not start system monitor worker: {error}");
            if let Ok(mut state) = snapshot.lock() {
                state.collector_status = "error".into();
                state.issues = vec!["无法启动系统监控，请重新打开 FlowHub。".into()];
            }
            None
        }
    };
    app.manage(MonitorRuntime {
        snapshot,
        commands,
        worker: Mutex::new(worker),
    });
}

pub fn set_visible(app: &AppHandle, visible: bool) {
    set_consumer_visible(app, Consumer::Monitor, visible);
}

pub fn set_quick_cards_visible(app: &AppHandle, visible: bool) {
    set_consumer_visible(app, Consumer::QuickCards, visible);
}

fn set_consumer_visible(app: &AppHandle, consumer: Consumer, visible: bool) {
    if let Some(runtime) = app.try_state::<MonitorRuntime>() {
        let _ = runtime
            .commands
            .send(WorkerCommand::Visible(consumer, visible));
    }
}

pub fn shutdown(app: &AppHandle) {
    if let Some(runtime) = app.try_state::<MonitorRuntime>() {
        let _ = runtime.commands.send(WorkerCommand::Shutdown);
        if let Ok(mut thread) = runtime.worker.lock() {
            if let Some(thread) = thread.take() {
                let _ = thread.join();
            }
        }
    }
}

#[tauri::command]
pub fn get_system_monitor_snapshot(app: AppHandle) -> Result<Snapshot, String> {
    let state = app
        .try_state::<MonitorRuntime>()
        .ok_or("系统监控尚未初始化")?;
    let snapshot = state
        .snapshot
        .lock()
        .map_err(|_| "系统监控状态不可用")?
        .clone();
    Ok(snapshot)
}

#[tauri::command]
pub fn retry_system_monitor(app: AppHandle) -> Result<(), String> {
    send(&app, WorkerCommand::Retry)
}

#[tauri::command]
pub fn start_system_monitor_fps(app: AppHandle, process_id: Option<u32>) -> Result<(), String> {
    if process_id == Some(0) || process_id == Some(std::process::id()) {
        return Err("请选择其他应用的有效进程 ID".into());
    }
    send(&app, WorkerCommand::StartFps(process_id))
}

#[tauri::command]
pub fn stop_system_monitor_fps(app: AppHandle) -> Result<(), String> {
    send(&app, WorkerCommand::StopFps)
}

fn send(app: &AppHandle, command: WorkerCommand) -> Result<(), String> {
    app.try_state::<MonitorRuntime>()
        .ok_or("系统监控尚未初始化")?
        .commands
        .send(command)
        .map_err(|_| "系统监控已退出".into())
}

fn resource_path(app: &AppHandle, relative: &str) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    let root = {
        let _ = app;
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources")
    };
    #[cfg(not(debug_assertions))]
    let root = app.path().resource_dir().map_err(|e| e.to_string())?;
    let path = root.join(relative);
    if !path.is_file() {
        log::error!("System monitor resource missing: {}", path.display());
        return Err("采集组件不完整，请重新安装 FlowHub。".into());
    }
    Ok(path)
}

struct Worker {
    app: AppHandle,
    snapshot: Arc<Mutex<Snapshot>>,
    demand: CollectionDemand,
    hardware: Option<HardwareProcess>,
    fps: Option<FpsSession>,
}

impl Worker {
    fn new(app: AppHandle, snapshot: Arc<Mutex<Snapshot>>) -> Self {
        Self {
            app,
            snapshot,
            demand: CollectionDemand::default(),
            hardware: None,
            fps: None,
        }
    }

    fn update(&self, apply: impl FnOnce(&mut Snapshot)) {
        if let Ok(mut snapshot) = self.snapshot.lock() {
            apply(&mut snapshot);
        }
        let _ = self.app.emit("system-monitor:update", ());
    }

    fn start_hardware(&mut self) {
        self.hardware = None;
        self.update(|snapshot| {
            reset_hardware_sample(snapshot, "starting");
        });
        match resource_path(&self.app, "monitor/FlowHub.Monitor.exe")
            .and_then(HardwareProcess::start)
        {
            Ok(process) => self.hardware = Some(process),
            Err(error) => self.update(|snapshot| {
                snapshot.collector_status = "error".into();
                snapshot.issues = vec![error];
            }),
        }
    }

    fn run(mut self, commands: mpsc::Receiver<WorkerCommand>) {
        loop {
            match commands.recv_timeout(Duration::from_millis(100)) {
                Ok(WorkerCommand::Visible(consumer, visible)) => {
                    let change = self.demand.set_visible(consumer, visible);
                    if change.stop_fps {
                        self.fps = None;
                        self.update(|snapshot| snapshot.fps = FpsSnapshot::default());
                    }
                    match change.hardware {
                        Some(true) => self.start_hardware(),
                        Some(false) => {
                            self.hardware = None;
                            self.update(|snapshot| reset_hardware_sample(snapshot, "stopped"));
                        }
                        None => {}
                    }
                }
                Ok(WorkerCommand::Retry) if self.demand.hardware_active() => self.start_hardware(),
                Ok(WorkerCommand::StartFps(pid)) if self.demand.monitor => {
                    self.fps = None;
                    self.update(|snapshot| {
                        snapshot.fps = FpsSnapshot {
                            status: "starting".into(),
                            process_id: pid,
                            message: Some("正在连接帧率采集器…".into()),
                            ..FpsSnapshot::default()
                        }
                    });
                    match resource_path(&self.app, "presentmon/PresentMon.exe")
                        .and_then(|exe| FpsSession::start(exe, pid))
                    {
                        Ok(session) => self.fps = Some(session),
                        Err(error) => self.update(|snapshot| {
                            snapshot.fps = FpsSnapshot {
                                status: "error".into(),
                                process_id: pid,
                                message: Some(error),
                                ..FpsSnapshot::default()
                            }
                        }),
                    }
                }
                Ok(WorkerCommand::StopFps) => {
                    self.fps = None;
                    self.update(|snapshot| snapshot.fps = FpsSnapshot::default());
                }
                Ok(WorkerCommand::Shutdown) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                _ => {}
            }

            let hardware_change = self.hardware.as_mut().and_then(HardwareProcess::poll);
            if let Some(change) = hardware_change {
                self.update(|snapshot| match change {
                    HardwareUpdate::Sample(sample) => {
                        snapshot.sampled_at_ms = sample.sampled_at_ms;
                        snapshot.hardware = sample.hardware;
                        snapshot.issues = sample.issues;
                        snapshot.collector_status = "running".into();
                    }
                    HardwareUpdate::Error(message) => {
                        snapshot.collector_status = "error".into();
                        snapshot.issues = vec![message];
                    }
                    HardwareUpdate::Stale => {
                        snapshot.collector_status = "stale".into();
                        snapshot.issues = vec!["硬件数据已停止更新，可点击重试重新连接。".into()];
                    }
                });
            }
            let fps_change = self.fps.as_mut().and_then(FpsSession::poll);
            if let Some(reading) = fps_change {
                self.update(|snapshot| snapshot.fps = reading);
            }
        }
        self.hardware = None;
        self.fps = None;
    }
}

/// A new collection session must not present the previous session's reading as live.
/// Error/stale updates keep their original timestamp until an explicit retry.
fn reset_hardware_sample(snapshot: &mut Snapshot, status: &str) {
    snapshot.sampled_at_ms = 0;
    snapshot.hardware.clear();
    snapshot.issues.clear();
    snapshot.collector_status = status.into();
}

enum HardwareUpdate {
    Sample(HardwareSample),
    Error(String),
    Stale,
}

struct HardwareProcess {
    child: Child,
    readings: mpsc::Receiver<Result<HardwareSample, String>>,
    errors: Arc<Mutex<String>>,
    last_reading: Instant,
    stale_reported: bool,
    exited: bool,
}

impl HardwareProcess {
    fn start(executable: PathBuf) -> Result<Self, String> {
        let mut command = Command::new(&executable);
        let mut child = hidden(&mut command)
            .current_dir(executable.parent().ok_or("硬件采集组件路径无效")?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("无法启动硬件采集组件：{e}"))?;
        let output = child.stdout.take().ok_or("硬件采集标准输出不可用")?;
        let errors = stderr_reader(child.stderr.take().ok_or("硬件采集标准错误不可用")?);
        let (tx, readings) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines() {
                let message = line
                    .map_err(|e| format!("无法读取硬件数据：{e}"))
                    .and_then(|line| {
                        serde_json::from_str::<HardwareSample>(&line)
                            .map_err(|e| format!("硬件采集协议错误：{e}"))
                    });
                if tx.send(message).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            readings,
            errors,
            last_reading: Instant::now(),
            stale_reported: false,
            exited: false,
        })
    }

    fn poll(&mut self) -> Option<HardwareUpdate> {
        if self.exited {
            return None;
        }
        let mut result = None;
        while let Ok(reading) = self.readings.try_recv() {
            result = Some(match reading {
                Ok(sample) => {
                    self.last_reading = Instant::now();
                    self.stale_reported = false;
                    HardwareUpdate::Sample(sample)
                }
                Err(error) => HardwareUpdate::Error(error),
            });
        }
        match self.child.try_wait() {
            Ok(Some(status)) => {
                self.exited = true;
                let detail = self
                    .errors
                    .lock()
                    .map(|e| e.trim().to_owned())
                    .unwrap_or_default();
                result = Some(HardwareUpdate::Error(format!(
                    "硬件采集组件已退出（{status}）{detail}"
                )));
            }
            Err(error) => {
                result = Some(HardwareUpdate::Error(format!(
                    "无法读取采集进程状态：{error}"
                )))
            }
            Ok(None)
                if !self.stale_reported
                    && self.last_reading.elapsed() >= Duration::from_secs(8) =>
            {
                self.stale_reported = true;
                result = Some(HardwareUpdate::Stale);
            }
            _ => {}
        }
        result
    }
}

impl Drop for HardwareProcess {
    fn drop(&mut self) {
        if let Some(mut input) = self.child.stdin.take() {
            let _ = input.write_all(b"quit\n");
        }
        terminate_child(&mut self.child, Duration::from_millis(900));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_quick_cards_keeps_the_open_monitor_collector_running() {
        let mut demand = CollectionDemand::default();
        assert_eq!(
            demand.set_visible(Consumer::QuickCards, true),
            DemandChange {
                hardware: Some(true),
                stop_fps: false
            },
        );
        assert_eq!(
            demand.set_visible(Consumer::Monitor, true),
            DemandChange::default(),
        );
        assert_eq!(
            demand.set_visible(Consumer::QuickCards, false),
            DemandChange::default(),
        );
        assert!(demand.hardware_active());
        assert!(demand.monitor);
        assert_eq!(
            demand.set_visible(Consumer::Monitor, false),
            DemandChange {
                hardware: Some(false),
                stop_fps: true
            },
        );
        assert!(!demand.hardware_active());
    }

    #[test]
    fn closing_monitor_stops_fps_but_cards_keep_the_same_hardware_session() {
        let mut demand = CollectionDemand::default();
        assert_eq!(
            demand.set_visible(Consumer::Monitor, true).hardware,
            Some(true),
        );
        assert_eq!(
            demand.set_visible(Consumer::QuickCards, true),
            DemandChange::default(),
        );
        assert_eq!(
            demand.set_visible(Consumer::Monitor, false),
            DemandChange {
                hardware: None,
                stop_fps: true
            },
        );
        assert!(demand.hardware_active());
        assert!(
            !demand.monitor,
            "quick cards must not authorize a new FPS session"
        );
        assert_eq!(
            demand.set_visible(Consumer::Monitor, true),
            DemandChange::default(),
            "reopening the monitor must not replace the cards' hardware process",
        );
        demand.set_visible(Consumer::Monitor, false);
        assert_eq!(
            demand.set_visible(Consumer::QuickCards, false),
            DemandChange {
                hardware: Some(false),
                stop_fps: false
            },
        );
    }

    #[test]
    fn duplicate_visibility_notifications_do_not_restart_or_stop_collection() {
        let mut demand = CollectionDemand::default();
        for consumer in [Consumer::Monitor, Consumer::QuickCards] {
            assert_eq!(demand.set_visible(consumer, false), DemandChange::default());
        }
        demand.set_visible(Consumer::QuickCards, true);
        for _ in 0..3 {
            assert_eq!(
                demand.set_visible(Consumer::QuickCards, true),
                DemandChange::default(),
            );
            assert_eq!(
                demand.set_visible(Consumer::Monitor, false),
                DemandChange::default(),
            );
        }
        assert!(demand.hardware_active());
        demand.set_visible(Consumer::QuickCards, false);
        assert_eq!(
            demand.set_visible(Consumer::QuickCards, false),
            DemandChange::default(),
        );
    }

    #[test]
    fn restarting_or_stopping_hardware_clears_old_samples_without_resetting_fps() {
        for status in ["starting", "stopped"] {
            let sample: HardwareSample = serde_json::from_str(
                r#"{
                "sampled_at_ms": 1000,
                "hardware": [{ "id": "cpu/0", "name": "CPU", "kind": "cpu",
                    "load_percent": 42.0, "temperature_c": null,
                    "sensors": [], "cores": [] }], "issues": []
            }"#,
            )
            .unwrap();
            let mut snapshot = Snapshot {
                sampled_at_ms: sample.sampled_at_ms,
                hardware: sample.hardware,
                collector_status: "stale".into(),
                issues: vec!["采集已停止更新".into()],
                fps: FpsSnapshot {
                    status: "running".into(),
                    fps: Some(60.0),
                    ..FpsSnapshot::default()
                },
            };
            reset_hardware_sample(&mut snapshot, status);
            assert_eq!(snapshot.collector_status, status);
            assert_eq!(snapshot.sampled_at_ms, 0);
            assert!(snapshot.hardware.is_empty());
            assert!(snapshot.issues.is_empty());
            assert_eq!(snapshot.fps.status, "running");
            assert_eq!(snapshot.fps.fps, Some(60.0));
        }
    }
}
