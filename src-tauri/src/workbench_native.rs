//! 独立工作台、任务栏信息胶囊与原生 Acrylic 快速卡片。
//! resident 是真实 WS_CHILD 窗口；不移动 Explorer 控件、不注入 Explorer，探测失败即隐藏。

use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex, MutexGuard,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg(not(windows))]
use tauri::{PhysicalPosition, PhysicalSize};

mod layout;
mod motion;
pub use motion::MotionPayload;
#[cfg(windows)]
mod probe;
#[cfg(windows)]
mod resident_window;

const WORKBENCH: &str = "workbench";
const QUICK_CARDS: &str = "quick-cards";
const ENABLED_SETTING: &str = "workbench.resident_enabled";

pub use layout::{Density, Edge, PixelRect};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ResidentStatus {
    pub enabled: bool,
    pub available: bool,
    pub reason: Option<String>,
    pub edge: Option<Edge>,
    pub density: Density,
    pub scale_factor: f64,
    pub bounds: Option<PixelRect>,
    pub taskbar_bounds: Option<PixelRect>,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct WorkbenchWindowState {
    pub visible: bool,
    pub pinned: bool,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct QuickCardsWindowState {
    pub visible: bool,
}

struct Shared {
    status: ResidentStatus,
    #[cfg(windows)]
    residents: std::collections::BTreeMap<isize, (isize, probe::Snapshot)>,
    parent: isize,
    resident_handle: isize,
    workbench_ready: bool,
    workbench_requested: bool,
    quick_cards_ready: bool,
    quick_cards_handle: isize,
    quick_window: QuickCardsWindowState,
    motion: motion::Motion,
    caption: String,
    reopen_armed: bool,
    hover_open: bool,
    work_area: Option<PixelRect>,
    desired_visible: bool,
    window: WorkbenchWindowState,
    ignore_blur_until: Option<Instant>,
}

/// 隐藏、动画结束或入口关闭时阻塞等待。所有就绪条件均在同一互斥锁下更新。
#[derive(Default)]
struct WorkerGate {
    stopped: AtomicBool,
    changed: Condvar,
}

impl WorkerGate {
    fn wait<'a, T>(
        &self,
        shared: &'a Mutex<T>,
        ready: impl Fn(&T) -> bool,
    ) -> Option<MutexGuard<'a, T>> {
        let state = self
            .changed
            .wait_while(shared.lock().ok()?, |s| {
                !self.stopped.load(Ordering::Acquire) && !ready(s)
            })
            .ok()?;
        (!self.stopped.load(Ordering::Acquire)).then_some(state)
    }

    fn stop<T>(&self, shared: &Mutex<T>) {
        let _state = shared.lock().unwrap_or_else(|e| e.into_inner());
        self.stopped.store(true, Ordering::Release);
        self.changed.notify_all();
    }
}

pub struct WorkbenchNativeState {
    shared: Arc<Mutex<Shared>>,
    workers: Arc<WorkerGate>,
}

impl Drop for WorkbenchNativeState {
    fn drop(&mut self) {
        self.workers.stop(&self.shared);
    }
}

fn notify_workers(app: &AppHandle) {
    if let Some(state) = app.try_state::<WorkbenchNativeState>() {
        state.workers.changed.notify_all();
    }
}

/// 在 settings state 初始化后、应用 setup 主线程中调用一次。
pub fn init(app: &AppHandle) {
    if app.try_state::<WorkbenchNativeState>().is_some() {
        return;
    }
    let enabled = app
        .try_state::<crate::commands::settings::SettingsState>()
        .and_then(|s| {
            s.0.lock()
                .ok()
                .and_then(|m| m.get_setting(ENABLED_SETTING).ok().flatten())
        })
        .map(|value| value == "true")
        .unwrap_or(true);
    let shared = Arc::new(Mutex::new(Shared {
        status: ResidentStatus {
            enabled,
            available: false,
            reason: Some("正在检测任务栏可用空间".into()),
            edge: None,
            density: Density::Full,
            scale_factor: 1.0,
            bounds: None,
            taskbar_bounds: None,
        },
        #[cfg(windows)]
        residents: Default::default(),
        parent: 0,
        resident_handle: 0,
        workbench_ready: false,
        workbench_requested: false,
        quick_cards_ready: false,
        quick_cards_handle: 0,
        quick_window: QuickCardsWindowState::default(),
        motion: motion::Motion::new(),
        caption: "快速卡片".into(),
        reopen_armed: false,
        hover_open: false,
        work_area: None,
        desired_visible: false,
        window: WorkbenchWindowState {
            visible: false,
            pinned: false,
        },
        ignore_blur_until: None,
    }));
    let workers = Arc::new(WorkerGate::default());
    app.manage(WorkbenchNativeState {
        shared: shared.clone(),
        workers: workers.clone(),
    });
    if let Err(error) = create_workbench(app, &shared) {
        log::error!("Failed to create workbench: {error}");
    }
    if let Err(error) = create_quick_cards(app, &shared) {
        log::error!("Failed to create quick cards: {error}");
    }
    start_motion_driver(app.clone(), shared.clone(), workers.clone());
    #[cfg(windows)]
    {
        probe::start_hover_monitor(app.clone(), shared.clone(), workers.clone());
        probe::start(app.clone(), shared, workers);
    }
    #[cfg(not(windows))]
    if let Ok(mut state) = shared.lock() {
        state.status.reason = Some("任务栏内嵌仅面向 Windows".into());
    }
}

/// 在应用 RunEvent::Exit 调用，监视线程的 COM 对象由其自身释放。
pub fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<WorkbenchNativeState>() {
        state.workers.stop(&state.shared);
        #[cfg(windows)]
        {
            for handle in resident_handles(&state.shared) {
                let hwnd = windows::Win32::Foundation::HWND(handle as *mut _);
                if resident_window::is_resident(hwnd) {
                    let _ = resident_window::destroy(hwnd);
                }
            }
        }
    }
}

fn shared(app: &AppHandle) -> Result<Arc<Mutex<Shared>>, String> {
    app.try_state::<WorkbenchNativeState>()
        .map(|s| s.shared.clone())
        .ok_or_else(|| "工作台尚未初始化".into())
}

#[cfg(windows)]
fn apply_mica_theme(window: &tauri::WebviewWindow, theme: Option<tauri::Theme>) {
    if let Err(error) =
        window_vibrancy::apply_mica(window, theme.map(|value| value == tauri::Theme::Dark))
    {
        log::warn!("Workbench mica unavailable: {error}");
        return;
    }
    crate::window_theme::verify_backdrop(window, windows::Win32::Graphics::Dwm::DWMSBT_MAINWINDOW);
}

#[cfg(windows)]
fn apply_rounded_corners(window: &tauri::WebviewWindow) {
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };
    if let Ok(hwnd) = window.hwnd() {
        let preference = DWMWCP_ROUND;
        unsafe {
            if let Err(error) = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &preference as *const _ as *const core::ffi::c_void,
                std::mem::size_of_val(&preference) as u32,
            ) {
                log::warn!("Native rounded corners unavailable: {error}");
            }
        }
    }
}

/// 所有原生表面跟随同一应用主题。
pub fn apply_theme(app: &AppHandle, mode: &str) -> Result<(), String> {
    let theme = crate::window_theme::preference(mode);
    for label in [WORKBENCH, QUICK_CARDS] {
        if let Some(window) = app.get_webview_window(label) {
            window.set_theme(theme).map_err(|error| error.to_string())?;
            #[cfg(windows)]
            if label == WORKBENCH {
                apply_mica_theme(&window, theme);
            } else {
                apply_cards_acrylic(&window);
            }
        }
    }
    #[cfg(windows)]
    if let Ok(shared) = shared(app) {
        for handle in resident_handles(&shared) {
            let hwnd = windows::Win32::Foundation::HWND(handle as *mut _);
            if resident_window::is_resident(hwnd) {
                resident_window::refresh_theme(hwnd);
            }
        }
    }
    Ok(())
}

#[cfg(windows)]
fn apply_cards_acrylic(window: &tauri::WebviewWindow) {
    if let Err(error) = window_vibrancy::apply_acrylic(window, None) {
        log::warn!("Quick cards acrylic unavailable: {error}");
        return;
    }
    crate::window_theme::verify_backdrop(
        window,
        windows::Win32::Graphics::Dwm::DWMSBT_TRANSIENTWINDOW,
    );
}

fn create_workbench(app: &AppHandle, shared: &Arc<Mutex<Shared>>) -> Result<(), String> {
    let theme = crate::window_theme::saved_preference(app)?;
    let window = crate::native_popup::attach(
        WebviewWindowBuilder::new(app, WORKBENCH, WebviewUrl::App("/workbench.html".into())),
        app,
        WORKBENCH,
    )
    .title("FlowHub 工作台")
    .theme(theme)
    .decorations(false)
    .transparent(true)
    .always_on_top(false)
    .skip_taskbar(false)
    .shadow(true)
    .focused(false)
    .resizable(true)
    .inner_size(1040.0, 720.0)
    .min_inner_size(740.0, 480.0)
    .center()
    .visible(false)
    .build()
    .map_err(|error| error.to_string())?;
    #[cfg(windows)]
    {
        apply_mica_theme(&window, theme);
        apply_rounded_corners(&window);
    }
    let app = app.clone();
    let shared = shared.clone();
    window.on_window_event(move |event| {
        match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                // 前端保存便笺成功后调用 minimize_workbench。
                if let Err(error) = app.emit_to(WORKBENCH, "workbench:close-requested", ()) {
                    log::warn!("Unable to request workbench save before minimize: {error}");
                }
            }
            tauri::WindowEvent::Focused(_) | tauri::WindowEvent::Resized(_) => {
                if let Some(window) = app.get_webview_window(WORKBENCH) {
                    let visible = window.is_visible().unwrap_or(false)
                        && !window.is_minimized().unwrap_or(false);
                    if let Ok(mut state) = shared.lock() {
                        if state.window.visible != visible {
                            state.window.visible = visible;
                            emit_window_state(&app, state.window);
                        }
                    }
                }
            }
            #[cfg(windows)]
            tauri::WindowEvent::ThemeChanged(theme) => {
                if let Some(window) = app.get_webview_window(WORKBENCH) {
                    apply_mica_theme(&window, Some(*theme));
                }
            }
            _ => {}
        }
    });
    Ok(())
}

fn create_quick_cards(app: &AppHandle, shared: &Arc<Mutex<Shared>>) -> Result<(), String> {
    let theme = crate::window_theme::saved_preference(app)?;
    let window = crate::native_popup::attach(
        WebviewWindowBuilder::new(
            app,
            QUICK_CARDS,
            WebviewUrl::App("/quick-cards.html".into()),
        ),
        app,
        QUICK_CARDS,
    )
    .title("FlowHub 快速卡片")
    .theme(theme)
    .decorations(false)
    .transparent(true)
    // Clear the host HWND on its first paint too. A transparent WebView alone
    // can expose a white client area when the hidden Acrylic window is shown.
    .background_color(tauri::window::Color(0, 0, 0, 0))
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(true)
    .focused(false)
    .resizable(false)
    .inner_size(860.0, 250.0)
    .visible(false)
    .build()
    .map_err(|error| error.to_string())?;
    #[cfg(windows)]
    {
        shared
            .lock()
            .map_err(|_| "卡片状态不可用")?
            .quick_cards_handle = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        apply_cards_acrylic(&window);
        apply_rounded_corners(&window);
    }
    let app = app.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = hide_quick_cards_now(&app);
        }
        #[cfg(windows)]
        tauri::WindowEvent::ThemeChanged(_) => {
            if let Some(window) = app.get_webview_window(QUICK_CARDS) {
                apply_cards_acrylic(&window);
            }
        }
        _ => {}
    });
    Ok(())
}

fn emit_placement(app: &AppHandle, status: &ResidentStatus) {
    let _ = app.emit("workbench:placement", status);
}

fn emit_window_state(app: &AppHandle, state: WorkbenchWindowState) {
    let _ = app.emit("workbench:window-state", state);
}

fn emit_quick_window_state(app: &AppHandle, state: QuickCardsWindowState) {
    if state.visible {
        notify_workers(app);
    }
    let _ = app.emit("quick-cards:window-state", state);
}

fn emit_motion(app: &AppHandle, state: &Shared) {
    if state.motion.active() {
        notify_workers(app);
    }
    let _ = app.emit_to(
        QUICK_CARDS,
        "quick-cards:motion",
        state.motion.payload(Instant::now(), &state.caption),
    );
}

fn start_motion_driver(app: AppHandle, shared: Arc<Mutex<Shared>>, workers: Arc<WorkerGate>) {
    if let Err(error) = std::thread::Builder::new()
        .name("quick-cards-motion".into())
        .spawn(move || {
            let pending = Arc::new(AtomicBool::new(false));
            while let Some(state) =
                workers.wait(&shared, |s| s.quick_window.visible && s.motion.active())
            {
                drop(state);
                if !pending.swap(true, Ordering::AcqRel) {
                    let app_main = app.clone();
                    let pending_main = pending.clone();
                    let workers_main = workers.clone();
                    if app
                        .run_on_main_thread(move || {
                            if !workers_main.stopped.load(Ordering::Acquire) {
                                if let Err(error) = advance_quick_cards_frame(&app_main) {
                                    log::warn!("Quick cards animation failed: {error}");
                                }
                            }
                            pending_main.store(false, Ordering::Release);
                        })
                        .is_err()
                    {
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(16));
            }
        })
    {
        log::error!("Unable to start quick cards motion driver: {error}");
    }
}

fn set_quick_cards_rect(window: &tauri::WebviewWindow, rect: PixelRect) -> Result<(), String> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER,
        };
        SetWindowPos(
            window.hwnd().map_err(|e| e.to_string())?,
            None,
            rect.x,
            rect.y,
            rect.width,
            rect.height,
            SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
        )
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    {
        window
            .set_size(PhysicalSize::new(rect.width as u32, rect.height as u32))
            .map_err(|e| e.to_string())?;
        window
            .set_position(PhysicalPosition::new(rect.x, rect.y))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Tao's undecorated shadow keeps nonclient insets. The fixed WebView canvas must
/// describe the final client size, while the HWND morph continues using outer bounds.
fn quick_cards_client_size(
    window: &tauri::WebviewWindow,
    destination: PixelRect,
    scale: f64,
) -> Result<(i32, i32), String> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::{
            Foundation::{POINT, RECT},
            Graphics::Gdi::ClientToScreen,
            UI::{
                HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
                WindowsAndMessaging::{
                    GetClientRect, GetWindowRect, SM_CXPADDEDBORDER, SM_CXSIZEFRAME,
                },
            },
        };
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        let mut outer = RECT::default();
        let mut client = RECT::default();
        let mut origin = POINT::default();
        GetWindowRect(hwnd, &mut outer).map_err(|e| e.to_string())?;
        GetClientRect(hwnd, &mut client).map_err(|e| e.to_string())?;
        ClientToScreen(hwnd, &mut origin)
            .ok()
            .map_err(|e| e.to_string())?;
        let current_dpi = GetDpiForWindow(hwnd).max(1);
        let target_dpi = (scale * 96.0).round().max(1.0) as u32;
        let (horizontal, vertical) = if current_dpi == target_dpi {
            (
                outer.right - outer.left - (client.right - client.left),
                outer.bottom - outer.top - (client.bottom - client.top),
            )
        } else {
            // Match Tao's shadow WM_NCCALCSIZE at the destination monitor. Frame
            // metrics round separately at each DPI, so scaling the total is inexact.
            let frame = GetSystemMetricsForDpi(SM_CXSIZEFRAME, target_dpi)
                + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, target_dpi);
            let top = ((origin.y - outer.top) as f64 * target_dpi as f64 / current_dpi as f64)
                .round() as i32;
            (frame * 2, frame + top)
        };
        Ok((
            (destination.width - horizontal).max(1),
            (destination.height - vertical).max(1),
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = (window, scale);
        Ok((destination.width, destination.height))
    }
}

#[cfg(windows)]
fn resident_handles(shared: &Mutex<Shared>) -> Vec<isize> {
    shared
        .lock()
        .map(|s| s.residents.values().map(|e| e.0).collect())
        .unwrap_or_default()
}

// Finish the old screen's session before starting a morph at the new capsule.
#[cfg(windows)]
fn end_resident_session(app: &AppHandle) -> Result<(), String> {
    let shared = shared(app)?;
    {
        let mut state = shared.lock().map_err(|_| "卡片状态不可用")?;
        state.desired_visible = false;
        if !state.quick_window.visible {
            return Ok(());
        }
    }
    crate::native_popup::close_owner(app, QUICK_CARDS);
    suppress_resident(app, false);
    let window = app
        .get_webview_window(QUICK_CARDS)
        .ok_or("快速卡片窗口未创建")?;
    window.hide().map_err(|e| e.to_string())?;
    let mut state = shared.lock().unwrap();
    state.desired_visible = false;
    state.hover_open = false;
    state.reopen_armed = false;
    state.motion.retarget(false, Instant::now());
    state.motion.finish();
    state.quick_window.visible = false;
    emit_motion(app, &state);
    emit_quick_window_state(app, state.quick_window);
    drop(state);
    crate::system_monitor::runtime::set_quick_cards_visible(app, false);
    Ok(())
}

fn suppress_resident(app: &AppHandle, suppressed: bool) {
    #[cfg(windows)]
    if let Ok(shared) = shared(app) {
        let hwnd = windows::Win32::Foundation::HWND(
            shared
                .lock()
                .map(|state| state.resident_handle)
                .unwrap_or(0) as *mut _,
        );
        if resident_window::is_resident(hwnd) {
            if let Err(error) = resident_window::set_suppressed(hwnd, suppressed) {
                log::warn!("Resident motion handoff failed: {error}");
            }
        }
    }
}

/// 更新目标几何但不改变开关意图；任务栏探测不会重新播放展开动画。
fn update_quick_cards_placement(app: &AppHandle) -> Result<(), String> {
    let shared = shared(app)?;
    let (bounds, edge, scale, work_area) = {
        let state = shared.lock().map_err(|_| "卡片状态不可用")?;
        (
            state.status.bounds,
            state.status.edge.unwrap_or(Edge::Bottom),
            state.status.scale_factor,
            state.work_area,
        )
    };
    let (work_area, scale) = if let Some(area) = work_area {
        (area, scale)
    } else {
        let monitor = app
            .primary_monitor()
            .map_err(|e| e.to_string())?
            .ok_or("未找到显示器")?;
        let area = monitor.work_area();
        (
            PixelRect {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width as i32,
                height: area.size.height as i32,
            },
            monitor.scale_factor(),
        )
    };
    let destination = layout::quick_cards_rect(work_area, bounds, Some(edge), scale);
    let window = app
        .get_webview_window(QUICK_CARDS)
        .ok_or("快速卡片窗口未创建")?;
    let client_size = quick_cards_client_size(&window, destination, scale)?;
    let source = bounds.unwrap_or_else(|| {
        let width = (236.0 * scale).round() as i32;
        let height = (32.0 * scale).round() as i32;
        PixelRect {
            x: destination.x + (destination.width - width) / 2,
            y: if edge == Edge::Bottom {
                destination.bottom() - height
            } else {
                destination.y
            },
            width,
            height,
        }
    });
    let changed = {
        let mut state = shared.lock().map_err(|_| "卡片状态不可用")?;
        let changed = state.motion.relocate(
            source,
            destination,
            edge,
            scale,
            client_size,
            Instant::now(),
        );
        if changed {
            emit_motion(app, &state);
        }
        changed && state.quick_window.visible
    };
    if changed {
        advance_quick_cards_frame(app)?;
    }
    Ok(())
}

fn advance_quick_cards_frame(app: &AppHandle) -> Result<(), String> {
    let shared = shared(app)?;
    let (sample, phase, revision) = {
        let state = shared.lock().map_err(|_| "卡片状态不可用")?;
        if !state.quick_window.visible {
            return Ok(());
        }
        (
            state.motion.sample(Instant::now()),
            state.motion.phase,
            state.motion.revision,
        )
    };
    let window = app
        .get_webview_window(QUICK_CARDS)
        .ok_or("快速卡片窗口未创建")?;
    {
        let state = shared.lock().map_err(|_| "卡片状态不可用")?;
        if state.motion.revision != revision
            || (phase == motion::Phase::Closing && state.desired_visible)
            || (phase == motion::Phase::Opening && !state.desired_visible)
        {
            return Ok(());
        }
    }
    set_quick_cards_rect(&window, sample.rect)?;
    if !sample.finished || !matches!(phase, motion::Phase::Opening | motion::Phase::Closing) {
        return Ok(());
    }
    if phase == motion::Phase::Closing {
        {
            let state = shared.lock().map_err(|_| "卡片状态不可用")?;
            if state.motion.revision != revision || state.desired_visible {
                return Ok(());
            }
        }
        // 源胶囊先在尚未隐藏的面板后恢复，交接在同一个UI turn完成。
        suppress_resident(app, false);
        window.hide().map_err(|e| e.to_string())?;
    }
    let closed = {
        let mut state = shared.lock().map_err(|_| "卡片状态不可用")?;
        if state.motion.revision != revision {
            return Ok(());
        }
        state.motion.finish();
        if phase == motion::Phase::Closing {
            state.quick_window.visible = false;
            state.hover_open = false;
            state.reopen_armed = false;
        }
        emit_motion(app, &state);
        if phase == motion::Phase::Closing {
            emit_quick_window_state(app, state.quick_window);
        }
        phase == motion::Phase::Closing
    };
    if closed {
        crate::system_monitor::runtime::set_quick_cards_visible(app, false);
    }
    Ok(())
}

fn show_quick_cards_now(app: &AppHandle, refocus_if_open: bool) -> Result<(), String> {
    let shared = shared(app)?;
    {
        let state = shared.lock().map_err(|_| "卡片状态不可用")?;
        if !state.quick_cards_ready || !state.desired_visible {
            return Ok(());
        }
    }
    update_quick_cards_placement(app)?;
    let (was_visible, rect, changed) = {
        let mut state = shared.lock().map_err(|_| "卡片状态不可用")?;
        let changed = state.motion.retarget(true, Instant::now());
        state.reopen_armed = false;
        if changed {
            state.ignore_blur_until = Some(Instant::now() + Duration::from_millis(300));
            emit_motion(app, &state);
        }
        (
            state.quick_window.visible,
            state.motion.sample(Instant::now()).rect,
            changed,
        )
    };
    let window = app
        .get_webview_window(QUICK_CARDS)
        .ok_or("快速卡片窗口未创建")?;
    if !was_visible {
        crate::capture_prev_window_hwnd(app);
        set_quick_cards_rect(&window, rect)?;
        window.show().map_err(|e| e.to_string())?;
        suppress_resident(app, true);
        let state = {
            let mut state = shared.lock().map_err(|_| "卡片状态不可用")?;
            state.quick_window.visible = true;
            state.quick_window
        };
        crate::system_monitor::runtime::set_quick_cards_visible(
            app,
            crate::quick_cards::hardware_enabled(app),
        );
        emit_quick_window_state(app, state);
    }
    if changed || refocus_if_open {
        // Both hover and click need an active HWND for the Acrylic backdrop.
        window.set_focus().map_err(|e| e.to_string())?;
    }
    if changed {
        advance_quick_cards_frame(app)?;
    }
    Ok(())
}

fn begin_quick_cards_close(app: &AppHandle, reopen_on_return: bool) -> Result<(), String> {
    let shared = shared(app)?;
    let changed = {
        let mut state = shared.lock().map_err(|_| "卡片状态不可用")?;
        state.desired_visible = false;
        if !state.quick_window.visible {
            return Ok(());
        }
        let changed = state.motion.retarget(false, Instant::now());
        if changed {
            state.reopen_armed = reopen_on_return;
            emit_motion(app, &state);
        }
        changed
    };
    if changed {
        advance_quick_cards_frame(app)?;
    }
    Ok(())
}

fn hide_quick_cards_now(app: &AppHandle) -> Result<(), String> {
    crate::native_popup::close_owner(app, QUICK_CARDS);
    begin_quick_cards_close(app, false)
}

#[tauri::command]
pub fn get_quick_cards_motion(app: AppHandle) -> Result<MotionPayload, String> {
    let shared = shared(&app)?;
    let state = shared.lock().map_err(|_| "卡片状态不可用")?;
    Ok(state.motion.payload(Instant::now(), &state.caption))
}

async fn on_quick_cards_main(
    app: AppHandle,
    action: impl FnOnce(&AppHandle) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let on_main = app.clone();
    app.run_on_main_thread(move || {
        let _ = sender.send(action(&on_main));
    })
    .map_err(|e| e.to_string())?;
    receiver
        .await
        .map_err(|_| "快速卡片主线程已退出".to_string())?
}

#[tauri::command]
pub async fn set_quick_cards_reduced_motion(app: AppHandle, reduced: bool) -> Result<(), String> {
    on_quick_cards_main(app, move |app| {
        let shared = shared(app)?;
        let changed = {
            let mut state = shared.lock().map_err(|_| "卡片状态不可用")?;
            let changed = state.motion.set_reduced(reduced, Instant::now());
            if changed {
                emit_motion(app, &state);
            }
            changed
        };
        if changed {
            advance_quick_cards_frame(app)?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn show_quick_cards(app: AppHandle) -> Result<(), String> {
    request_quick_cards(app, OpenSource::Action)
}

enum OpenSource {
    Hover,
    Action,
}

fn request_quick_cards(app: AppHandle, source: OpenSource) -> Result<(), String> {
    if app.get_webview_window(QUICK_CARDS).is_none() {
        return Err("快速卡片窗口未创建".into());
    }
    let shared = shared(&app)?;
    {
        let mut state = shared.lock().map_err(|_| "卡片状态不可用")?;
        // A first click after hover confirms the open capsule. Activation events
        // cannot identify that click now that hover itself gives the panel focus.
        match source {
            OpenSource::Action => state.hover_open = false,
            OpenSource::Hover if !state.desired_visible => state.hover_open = true,
            OpenSource::Hover => {}
        }
        state.desired_visible = true;
    }
    let on_main = app.clone();
    app.run_on_main_thread(move || {
        if let Err(error) = show_quick_cards_now(&on_main, matches!(source, OpenSource::Action)) {
            log::warn!("Unable to show quick cards: {error}");
        }
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn hide_quick_cards(app: AppHandle) -> Result<(), String> {
    let on_main = app.clone();
    app.run_on_main_thread(move || {
        if let Err(error) = hide_quick_cards_now(&on_main) {
            log::warn!("Unable to close quick cards: {error}");
        }
    })
    .map_err(|e| e.to_string())
}

fn toggle_quick_cards(app: AppHandle) -> Result<(), String> {
    let dismiss = {
        let shared = shared(&app)?;
        let state = shared.lock().map_err(|_| "卡片状态不可用")?;
        state.desired_visible && !state.hover_open
    };
    if dismiss {
        hide_quick_cards_now(&app)
    } else {
        show_quick_cards(app)
    }
}

#[tauri::command]
pub fn get_quick_cards_window_state(app: AppHandle) -> Result<QuickCardsWindowState, String> {
    Ok(shared(&app)?
        .lock()
        .map_err(|_| "卡片状态不可用")?
        .quick_window)
}

fn restore_workbench(app: &AppHandle) -> Result<(), String> {
    let shared = shared(app)?;
    if !shared
        .lock()
        .map_err(|_| "工作台状态不可用")?
        .workbench_ready
    {
        return Ok(());
    }
    let window = app
        .get_webview_window(WORKBENCH)
        .ok_or("工作台窗口未创建")?;
    crate::capture_prev_window_hwnd(app);
    window.unminimize().map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    let state = {
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        state.window.visible = true;
        state.window
    };
    emit_window_state(app, state);
    Ok(())
}

#[tauri::command]
pub fn show_workbench(app: AppHandle) -> Result<(), String> {
    shared(&app)?
        .lock()
        .map_err(|_| "工作台状态不可用")?
        .workbench_requested = true;
    let on_main = app.clone();
    app.run_on_main_thread(move || {
        if let Err(error) = restore_workbench(&on_main) {
            log::warn!("Unable to restore workbench: {error}");
        }
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn minimize_workbench(app: AppHandle) -> Result<(), String> {
    crate::native_popup::close_owner(&app, WORKBENCH);
    let window = app
        .get_webview_window(WORKBENCH)
        .ok_or("工作台窗口未创建")?;
    window.minimize().map_err(|e| e.to_string())?;
    let state = {
        let shared = shared(&app)?;
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        state.workbench_requested = false;
        state.window.visible = false;
        state.window
    };
    emit_window_state(&app, state);
    Ok(())
}

#[tauri::command]
pub fn toggle_workbench(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window(WORKBENCH)
        .ok_or("工作台窗口未创建")?;
    if window.is_minimized().map_err(|e| e.to_string())?
        || !window.is_focused().map_err(|e| e.to_string())?
    {
        show_workbench(app)
    } else {
        minimize_workbench(app)
    }
}

#[tauri::command]
pub fn set_workbench_pinned(app: AppHandle, pinned: bool) -> Result<(), String> {
    app.get_webview_window(WORKBENCH)
        .ok_or("工作台窗口未创建")?
        .set_always_on_top(pinned)
        .map_err(|e| e.to_string())?;
    let state = {
        let shared = shared(&app)?;
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        state.window.pinned = pinned;
        state.window
    };
    emit_window_state(&app, state);
    Ok(())
}

#[tauri::command]
pub fn get_resident_status(app: AppHandle) -> Result<ResidentStatus, String> {
    Ok(shared(&app)?
        .lock()
        .map_err(|_| "工作台状态不可用")?
        .status
        .clone())
}

#[tauri::command]
pub fn get_workbench_window_state(app: AppHandle) -> Result<WorkbenchWindowState, String> {
    Ok(shared(&app)?.lock().map_err(|_| "工作台状态不可用")?.window)
}

#[tauri::command]
pub fn set_resident_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    let settings = app
        .try_state::<crate::commands::settings::SettingsState>()
        .ok_or("设置尚未初始化")?;
    settings
        .0
        .lock()
        .map_err(|_| "设置状态不可用")?
        .set_setting(ENABLED_SETTING, if enabled { "true" } else { "false" })
        .map_err(|e| e.to_string())?;
    let shared = shared(&app)?;
    let status = {
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        state.status.enabled = enabled;
        state.status.available = false;
        state.status.reason = Some(
            if enabled {
                "正在检测任务栏可用空间"
            } else {
                "常驻入口已关闭"
            }
            .into(),
        );
        state.status.clone()
    };
    if !enabled {
        let on_main = app.clone();
        app.run_on_main_thread(move || {
            if let Err(error) = hide_quick_cards_now(&on_main) {
                log::warn!("Unable to close disabled quick cards: {error}");
            }
        })
        .map_err(|e| e.to_string())?;
        #[cfg(windows)]
        {
            for handle in resident_handles(&shared) {
                let hwnd = windows::Win32::Foundation::HWND(handle as *mut _);
                if resident_window::is_resident(hwnd) {
                    resident_window::hide(hwnd)?;
                }
            }
        }
    }
    notify_workers(&app);
    emit_placement(&app, &status);
    Ok(())
}

/// 初始化后以最小化窗口登记任务栏按钮；用户请求过打开时恢复窗口。
#[tauri::command]
pub fn workbench_ready(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != WORKBENCH {
        return Err("仅工作台可报告就绪".into());
    }
    let requested = {
        let shared = shared(&app)?;
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        if state.workbench_ready {
            return Ok(());
        }
        state.workbench_ready = true;
        state.workbench_requested
    };
    if requested {
        return restore_workbench(&app);
    }
    // 必须通过 Tauri 同步 Tao 的 VISIBLE / MINIMIZED 缓存。
    // 直接 ShowWindow 会只改变 HWND；之后 minimize 会按旧 VISIBLE=false 再次隐藏，任务栏按钮随之消失。
    window.minimize().map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    // 首次 show 的 SW_SHOWNOACTIVATE 可能恢复窗口，最终状态仍由 Tauri 收敛为最小化。
    window.minimize().map_err(|e| e.to_string())?;
    emit_window_state(
        &app,
        shared(&app)?.lock().map_err(|_| "工作台状态不可用")?.window,
    );
    Ok(())
}

#[tauri::command]
pub async fn quick_cards_ready(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != QUICK_CARDS {
        return Err("仅快速卡片可报告就绪".into());
    }
    on_quick_cards_main(app, |app| {
        shared(app)?
            .lock()
            .map_err(|_| "卡片状态不可用")?
            .quick_cards_ready = true;
        show_quick_cards_now(app, false)
    })
    .await
}

#[cfg(test)]
mod worker_tests {
    use super::*;

    #[test]
    fn inactive_worker_waits_for_its_condition_and_stops_while_hidden() {
        let gate = Arc::new(WorkerGate::default());
        let state = Arc::new(Mutex::new(false));
        let (tx, rx) = std::sync::mpsc::channel();
        let worker = {
            let gate = gate.clone();
            let state = state.clone();
            std::thread::spawn(move || {
                while let Some(mut visible) = gate.wait(&state, |v| *v) {
                    *visible = false;
                    tx.send(()).unwrap();
                }
            })
        };
        gate.changed.notify_all();
        assert!(rx.recv_timeout(Duration::from_millis(25)).is_err());
        *state.lock().unwrap() = true;
        gate.changed.notify_all();
        rx.recv_timeout(Duration::from_secs(2)).unwrap();
        gate.stop(&state);
        worker.join().unwrap();
        assert!(rx.try_recv().is_err());
    }
}
