//! PresentMon 2.3.1, native CSV columns. Rates are computed per swap chain;
//! summing multiple swap chains would incorrectly multiply an application's FPS.
use super::types::FpsSnapshot;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

pub(super) fn hidden(command: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x08000000)
}

pub(super) fn stderr_reader(stderr: impl std::io::Read + Send + 'static) -> Arc<Mutex<String>> {
    let errors = Arc::new(Mutex::new(String::new()));
    let output = errors.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if let Ok(mut text) = output.lock() {
                if text.len() + line.len() > 4000 {
                    text.clear();
                }
                text.push_str(&line);
                text.push('\n');
            }
        }
    });
    errors
}

pub(super) fn terminate_child(child: &mut Child, grace: Duration) {
    let deadline = Instant::now() + grace;
    while Instant::now() < deadline {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub struct FpsSession {
    child: Child,
    executable: PathBuf,
    session_name: String,
    errors: Arc<Mutex<String>>,
    readings: mpsc::Receiver<FpsSnapshot>,
    target: Arc<AtomicU32>,
    fixed_pid: Option<u32>,
    last_reading: Instant,
    current: FpsSnapshot,
    exited: bool,
    stopped: bool,
}

impl FpsSession {
    pub fn start(executable: PathBuf, process_id: Option<u32>) -> Result<Self, String> {
        let session_name = format!("FlowHubMonitor-{}", std::process::id());
        let mut command = Command::new(&executable);
        hidden(&mut command)
            .current_dir(executable.parent().ok_or("PresentMon 路径无效")?)
            .args([
                "--output_stdout",
                "--no_console_stats",
                "--no_track_input",
                "--no_track_gpu",
                "--session_name",
                &session_name,
                "--stop_existing_session",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(pid) = process_id {
            command.args(["--process_id", &pid.to_string()]);
        }
        let mut child = command
            .spawn()
            .map_err(|e| format!("无法启动 PresentMon：{e}"))?;
        let stdout = child.stdout.take().ok_or("PresentMon 标准输出不可用")?;
        let errors = stderr_reader(child.stderr.take().ok_or("PresentMon 标准错误不可用")?);
        let target = Arc::new(AtomicU32::new(process_id.unwrap_or(0)));
        let reader_target = target.clone();
        let (tx, readings) = mpsc::channel();
        std::thread::spawn(move || {
            let mut header: Option<Header> = None;
            let mut aggregate = Aggregator::default();
            let mut last_emit = Instant::now();
            let mut last_target = 0;
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let Some(fields) = csv_fields(&line) else {
                    continue;
                };
                if let Some(parsed) = Header::parse(&fields) {
                    header = Some(parsed);
                    continue;
                }
                let Some(header) = &header else { continue };
                let pid = reader_target.load(Ordering::Relaxed);
                if last_target != pid {
                    aggregate = Aggregator::default();
                    last_target = pid;
                    last_emit = Instant::now();
                }
                if let Some(frame) = header.frame(&fields, pid) {
                    aggregate.add(frame);
                }
                if last_emit.elapsed() >= Duration::from_millis(750) {
                    if let Some(reading) = aggregate.take(pid) {
                        if tx.send(reading).is_err() {
                            break;
                        }
                    }
                    last_emit = Instant::now();
                }
            }
        });
        Ok(Self {
            child,
            executable,
            session_name,
            errors,
            readings,
            target,
            fixed_pid: process_id,
            last_reading: Instant::now(),
            current: FpsSnapshot {
                status: "starting".into(),
                process_id,
                message: Some("正在连接帧率采集器…".into()),
                ..FpsSnapshot::default()
            },
            exited: false,
            stopped: false,
        })
    }

    pub fn poll(&mut self) -> Option<FpsSnapshot> {
        if self.exited {
            return None;
        }
        let mut changed = false;
        if self.fixed_pid.is_none() {
            let pid = foreground_pid();
            if pid != 0 && pid != std::process::id() && self.target.load(Ordering::Relaxed) != pid {
                self.target.store(pid, Ordering::Relaxed);
                self.current = FpsSnapshot {
                    status: "waiting".into(),
                    process_id: Some(pid),
                    message: Some("等待前台应用提交画面…".into()),
                    ..FpsSnapshot::default()
                };
                self.last_reading = Instant::now();
                changed = true;
            }
        }
        while let Ok(reading) = self.readings.try_recv() {
            if reading.process_id != Some(self.target.load(Ordering::Relaxed)) {
                continue;
            }
            self.last_reading = Instant::now();
            self.current = reading;
            changed = true;
        }
        match self.child.try_wait() {
            Ok(Some(status)) => {
                self.exited = true;
                let detail = self
                    .errors
                    .lock()
                    .map(|e| e.trim().to_owned())
                    .unwrap_or_default();
                let message = if detail.to_lowercase().contains("access denied") {
                    "帧率采集权限不足。请以管理员身份启动 FlowHub，或将当前账户加入 Performance Log Users 后重新登录。".to_owned()
                } else if detail.is_empty() {
                    format!("帧率采集器已退出（{status}），可重新开启。")
                } else {
                    format!("帧率采集器已退出：{detail}")
                };
                self.current.status = "error".into();
                self.current.message = Some(message);
                self.current.fps = None;
                self.current.frame_time_ms = None;
                changed = true;
            }
            Err(error) => {
                self.current.status = "error".into();
                self.current.message = Some(format!("无法读取帧率采集状态：{error}"));
                self.current.fps = None;
                self.current.frame_time_ms = None;
                changed = true;
            }
            Ok(None)
                if self.last_reading.elapsed() > Duration::from_secs(3)
                    && self.current.status != "waiting" =>
            {
                self.current.status = "waiting".into();
                self.current.message = Some("暂无提交帧数据；请切换到游戏或检查所选进程。".into());
                self.current.fps = None;
                self.current.frame_time_ms = None;
                changed = true;
            }
            _ => {}
        }
        changed.then(|| self.current.clone())
    }

    pub fn stop(&mut self) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        // Stop only our own ETW session. Killing the consumer alone can leave a trace running.
        let mut command = Command::new(&self.executable);
        if let Ok(mut terminator) = hidden(&mut command)
            .args([
                "--session_name",
                &self.session_name,
                "--terminate_existing_session",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            terminate_child(&mut terminator, Duration::from_millis(700));
        }
        terminate_child(&mut self.child, Duration::from_millis(300));
        self.exited = true;
    }
}

impl Drop for FpsSession {
    fn drop(&mut self) {
        self.stop();
    }
}

fn foreground_pid() -> u32 {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid));
    }
    pid
}

fn csv_fields(line: &str) -> Option<Vec<String>> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut chars = line.trim_start_matches('\u{feff}').chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' if quoted && chars.peek() == Some(&'"') => {
                current.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            ',' if !quoted => {
                fields.push(std::mem::take(&mut current));
            }
            _ => current.push(ch),
        }
    }
    if quoted {
        return None;
    }
    fields.push(current);
    Some(fields)
}

struct Header {
    application: usize,
    pid: usize,
    swapchain: usize,
    interval: usize,
}
impl Header {
    fn parse(fields: &[String]) -> Option<Self> {
        let column = |name| fields.iter().position(|f| f == name);
        Some(Self {
            application: column("Application")?,
            pid: column("ProcessID")?,
            swapchain: column("SwapChainAddress")?,
            interval: column("MsBetweenPresents")?,
        })
    }
    fn frame(&self, fields: &[String], target: u32) -> Option<Frame> {
        if target == 0 || fields.get(self.pid)?.parse::<u32>().ok()? != target {
            return None;
        }
        let interval = fields.get(self.interval)?.parse::<f64>().ok()?;
        // A long pause/minimize gap is not a current frame interval.
        if !interval.is_finite() || interval <= 0.0 || interval > 1000.0 {
            return None;
        }
        Some(Frame {
            application: fields.get(self.application)?.clone(),
            swapchain: fields.get(self.swapchain)?.clone(),
            interval,
        })
    }
}

struct Frame {
    application: String,
    swapchain: String,
    interval: f64,
}
#[derive(Default)]
struct Stream {
    application: String,
    count: u64,
    total_ms: f64,
}
#[derive(Default)]
struct Aggregator {
    streams: HashMap<String, Stream>,
}
impl Aggregator {
    fn add(&mut self, frame: Frame) {
        let stream = self.streams.entry(frame.swapchain).or_default();
        stream.application = frame.application;
        stream.count += 1;
        stream.total_ms += frame.interval;
    }
    fn take(&mut self, pid: u32) -> Option<FpsSnapshot> {
        let stream = self
            .streams
            .drain()
            .map(|(_, stream)| stream)
            .max_by_key(|s| s.count)?;
        if stream.count < 2 {
            return None;
        }
        let frame_ms = stream.total_ms / stream.count as f64;
        Some(FpsSnapshot {
            status: "running".into(),
            process_id: Some(pid),
            process_name: Some(stream.application),
            fps: Some(1000.0 / frame_ms),
            frame_time_ms: Some(frame_ms),
            message: Some("提交帧率 · 主交换链 · 最近采样均值".into()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_handles_quoted_executable_names_and_rejects_truncated_quotes() {
        assert_eq!(
            csv_fields("\"game, \"\"demo\"\".exe\",42,0x1,16.0").unwrap()[0],
            "game, \"demo\".exe"
        );
        assert!(csv_fields("\"unfinished,42").is_none());
    }

    #[test]
    fn frames_are_filtered_and_invalid_intervals_are_not_zero_fps() {
        let header = Header::parse(
            &csv_fields("Application,ProcessID,SwapChainAddress,MsBetweenPresents").unwrap(),
        )
        .unwrap();
        for row in [
            "a.exe,2,x,16",
            "a.exe,1,x,0",
            "a.exe,1,x,NaN",
            "a.exe,1,x,NA",
            "a.exe,1,x,-1",
            "a.exe,1,x,1200",
            "a.exe,1",
        ] {
            assert!(header.frame(&csv_fields(row).unwrap(), 1).is_none());
        }
        assert!(header
            .frame(&csv_fields("a.exe,1,x,16.67").unwrap(), 1)
            .is_some());
    }

    #[test]
    fn header_order_is_explicit_and_empty_or_one_frame_is_unavailable() {
        let header = Header::parse(
            &csv_fields("MsBetweenPresents,SwapChainAddress,Application,ProcessID").unwrap(),
        )
        .unwrap();
        let frame = header
            .frame(&csv_fields("20,x,game.exe,9").unwrap(), 9)
            .unwrap();
        assert_eq!(frame.interval, 20.0);
        assert!(header
            .frame(&csv_fields("20,x,game.exe,9").unwrap(), 0)
            .is_none());
        assert!(Header::parse(&csv_fields("warning: permission denied").unwrap()).is_none());
        let mut aggregate = Aggregator::default();
        assert!(aggregate.take(9).is_none());
        aggregate.add(frame);
        assert!(aggregate.take(9).is_none());
    }

    #[test]
    fn fps_uses_mean_intervals_and_never_adds_swapchain_rates() {
        let mut aggregate = Aggregator::default();
        for value in [10.0, 30.0, 20.0] {
            aggregate.add(Frame {
                application: "game.exe".into(),
                swapchain: "primary".into(),
                interval: value,
            });
        }
        for _ in 0..2 {
            aggregate.add(Frame {
                application: "game.exe".into(),
                swapchain: "secondary".into(),
                interval: 5.0,
            });
        }
        let reading = aggregate.take(5).unwrap();
        assert_eq!(reading.fps, Some(50.0));
        assert_eq!(reading.frame_time_ms, Some(20.0));
        assert!(aggregate.take(5).is_none());
    }
}
