//! Windows 工作台与实验性任务栏内嵌入口。
//! resident 是真实 WS_CHILD 窗口；不移动 Explorer 控件、不注入 Explorer，探测失败即隐藏。

use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
};

mod layout;
#[cfg(windows)]
mod probe;
#[cfg(windows)]
mod resident_window;

const WORKBENCH: &str = "workbench";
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

struct Shared {
    status: ResidentStatus,
    parent: isize,
    resident_handle: isize,
    workbench_ready: bool,
    workbench_handle: isize,
    hover_open: bool,
    blur_pending: bool,
    work_area: Option<PixelRect>,
    desired_visible: bool,
    activate_when_ready: bool,
    window: WorkbenchWindowState,
    ignore_blur_until: Option<Instant>,
    interaction_hold: bool,
}

pub struct WorkbenchNativeState {
    shared: Arc<Mutex<Shared>>,
    stop: Arc<AtomicBool>,
}

impl Drop for WorkbenchNativeState {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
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
        parent: 0,
        resident_handle: 0,
        workbench_ready: false,
        workbench_handle: 0,
        hover_open: false,
        blur_pending: false,
        work_area: None,
        desired_visible: false,
        activate_when_ready: false,
        window: WorkbenchWindowState {
            visible: false,
            pinned: false,
        },
        ignore_blur_until: None,
        interaction_hold: false,
    }));
    let stop = Arc::new(AtomicBool::new(false));
    app.manage(WorkbenchNativeState {
        shared: shared.clone(),
        stop: stop.clone(),
    });
    if let Err(error) = create_workbench(app, &shared) {
        log::error!("Failed to create workbench: {error}");
    }
    #[cfg(windows)]
    {
        probe::start_hover_monitor(app.clone(), shared.clone(), stop.clone());
        probe::start(app.clone(), shared, stop);
    }
    #[cfg(not(windows))]
    if let Ok(mut state) = shared.lock() {
        state.status.reason = Some("任务栏内嵌仅面向 Windows".into());
    }
}

/// 在应用 RunEvent::Exit 调用，监视线程的 COM 对象由其自身释放。
pub fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<WorkbenchNativeState>() {
        state.stop.store(true, Ordering::Release);
        #[cfg(windows)]
        {
            let handle = state.shared.lock().map(|s| s.resident_handle).unwrap_or(0);
            let hwnd = windows::Win32::Foundation::HWND(handle as *mut _);
            if resident_window::is_resident(hwnd) {
                let _ = resident_window::destroy(hwnd);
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
    if let Err(error) = window_vibrancy::apply_mica(
        window,
        theme.map(|value| value == tauri::Theme::Dark),
    ) {
        log::warn!("Workbench mica unavailable: {error}");
        return;
    }
    crate::window_theme::verify_backdrop(window, windows::Win32::Graphics::Dwm::DWMSBT_MAINWINDOW);
}

/// 与设置页使用同一主题模式；None 让原生窗口继续接收系统主题变化。
pub fn apply_theme(app: &AppHandle, mode: &str) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(WORKBENCH) {
        let theme = crate::window_theme::preference(mode);
        window.set_theme(theme).map_err(|error| error.to_string())?;
        #[cfg(windows)]
        apply_mica_theme(&window, theme);
    }
    Ok(())
}

fn create_workbench(app: &AppHandle, shared: &Arc<Mutex<Shared>>) -> Result<(), String> {
    let theme = crate::window_theme::saved_preference(app)?;
    let window =
        crate::native_popup::attach(WebviewWindowBuilder::new(app, WORKBENCH, WebviewUrl::App("/workbench.html".into())), app, WORKBENCH)
            .title("FlowHub 工作台")
            .theme(theme)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .focused(false)
            .resizable(false)
            .inner_size(1040.0, 720.0)
            .visible(false)
            .build()
            .map_err(|error| error.to_string())?;
    #[cfg(windows)]
    if let Ok(mut state) = shared.lock() {
        state.workbench_handle = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    }
    #[cfg(windows)]
    apply_mica_theme(&window, theme);
    // 窗口材质与外缘交给 DWM；WebView 只绘制内容表面，不模拟外层圆角。
    // ROUND 是系统圆角偏好，具体轮廓由 Windows 决定。
    #[cfg(windows)]
    {
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
        };
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        let preference = DWMWCP_ROUND;
        unsafe {
            if let Err(error) = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &preference as *const _ as *const core::ffi::c_void,
                std::mem::size_of_val(&preference) as u32,
            ) {
                log::warn!("Failed to set workbench rounded corners: {error}");
            }
        }
    }
    let app = app.clone();
    let shared = shared.clone();
    window.on_window_event(move |event| {
        #[cfg(windows)]
        if let tauri::WindowEvent::ThemeChanged(theme) = event {
            if let Some(window) = app.get_webview_window(WORKBENCH) {
                apply_mica_theme(&window, Some(*theme));
            }
        }
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            if let Err(error) = app.emit_to(WORKBENCH, "workbench:close-requested", ()) {
                log::warn!("Unable to request workbench save before close: {error}");
            }
            return;
        }
        if let tauri::WindowEvent::Focused(true) = event {
            if let Ok(mut state) = shared.lock() {
                state.hover_open = false;
                state.blur_pending = false;
            }
        }
        if let tauri::WindowEvent::Focused(false) = event {
            let should_hide = shared
                .lock()
                .map(|mut s| {
                    s.blur_pending = s.window.visible;
                    s.window.visible
                        && !s.window.pinned
                        && !s.interaction_hold
                        && s.ignore_blur_until
                            .map(|until| Instant::now() >= until)
                            .unwrap_or(true)
                })
                .unwrap_or(false);
            if should_hide {
                let _ = hide_now(&app);
            }
        }
    });
    Ok(())
}

fn emit_placement(app: &AppHandle, status: &ResidentStatus) {
    let _ = app.emit("workbench:placement", status);
}

fn emit_window_state(app: &AppHandle, state: WorkbenchWindowState) {
    let _ = app.emit("workbench:window-state", state);
}

fn show_now(app: &AppHandle) -> Result<(), String> {
    let shared = shared(app)?;
    let (ready, activate, bounds, edge, scale, work_area, was_visible) = {
        let state = shared.lock().map_err(|_| "工作台状态不可用")?;
        if !state.desired_visible {
            return Ok(());
        }
        (
            state.workbench_ready,
            state.activate_when_ready,
            state.status.bounds,
            state.status.edge,
            state.status.scale_factor,
            state.work_area,
            state.window.visible,
        )
    };
    if !ready {
        return Ok(());
    }
    // 入口展开前保留外部粘贴目标；应用内部互跳不会覆盖该目标。
    if !was_visible {
        crate::capture_prev_window_hwnd(app);
    }
    let window = app
        .get_webview_window(WORKBENCH)
        .ok_or("工作台窗口未创建")?;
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
    let rect = layout::workbench_rect(work_area, bounds, edge, scale);
    window
        .set_size(PhysicalSize::new(rect.width as u32, rect.height as u32))
        .map_err(|e| e.to_string())?;
    window
        .set_position(PhysicalPosition::new(rect.x, rect.y))
        .map_err(|e| e.to_string())?;
    {
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        state.ignore_blur_until = Some(Instant::now() + Duration::from_millis(350));
        state.blur_pending = false;
    }
    window.show().map_err(|e| e.to_string())?;
    if activate {
        window.set_focus().map_err(|e| e.to_string())?;
    }
    let state = {
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        state.window.visible = true;
        state.window
    };
    emit_window_state(app, state);
    Ok(())
}

fn hide_now(app: &AppHandle) -> Result<(), String> {
    crate::native_popup::close_owner(app, WORKBENCH);
    let shared = shared(app)?;
    let state = {
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        state.desired_visible = false;
        state.window.visible = false;
        state.interaction_hold = false;
        state.hover_open = false;
        state.blur_pending = false;
        state.window
    };
    if let Some(window) = app.get_webview_window(WORKBENCH) {
        window.hide().map_err(|e| e.to_string())?;
    }
    emit_window_state(app, state);
    Ok(())
}

#[tauri::command]
pub fn show_workbench(app: AppHandle, activate: Option<bool>) -> Result<(), String> {
    if app.get_webview_window(WORKBENCH).is_none() {
        return Err("工作台窗口未创建".into());
    }
    let shared = shared(&app)?;
    {
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        let activate = activate.unwrap_or(true);
        if activate {
            state.hover_open = false;
        } else if !state.desired_visible {
            state.hover_open = true;
        }
        state.desired_visible = true;
        state.activate_when_ready = activate;
    }
    let on_main = app.clone();
    app.run_on_main_thread(move || {
        if let Err(error) = show_now(&on_main) {
            log::warn!("Unable to show workbench: {error}");
        }
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn hide_workbench(app: AppHandle) -> Result<(), String> {
    hide_now(&app)
}

#[tauri::command]
pub fn toggle_workbench(app: AppHandle) -> Result<(), String> {
    let dismiss = {
        let shared = shared(&app)?;
        let state = shared.lock().map_err(|_| "工作台状态不可用")?;
        // Clicking a hover preview enters it; only an activated panel toggles closed.
        state.desired_visible && !state.hover_open
    };
    if dismiss {
        hide_now(&app)
    } else {
        show_workbench(app, Some(true))
    }
}

#[tauri::command]
pub fn set_workbench_pinned(app: AppHandle, pinned: bool) -> Result<(), String> {
    let shared = shared(&app)?;
    let state = {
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
        #[cfg(windows)]
        {
            let hwnd = windows::Win32::Foundation::HWND(
                shared
                    .lock()
                    .map_err(|_| "工作台状态不可用")?
                    .resident_handle as *mut _,
            );
            if resident_window::is_resident(hwnd) {
                resident_window::hide(hwnd)?;
            }
        }
    }
    emit_placement(&app, &status);
    Ok(())
}

/// 工作台在 React 挂载、监听器注册后调用；窗口身份由 Tauri 注入。
fn native_ready(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    let shared = shared(&app)?;
    match window.label() {
        WORKBENCH => {
            let state = {
                let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
                state.workbench_ready = true;
                state.window
            };
            emit_window_state(&app, state);
            show_now(&app)
        }
        _ => Err("该窗口不能完成工作台初始化".into()),
    }
}

#[tauri::command]
pub fn workbench_ready(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != WORKBENCH {
        return Err("仅工作台可报告就绪".into());
    }
    native_ready(app, window)
}

#[tauri::command]
pub fn set_workbench_interaction_hold(app: AppHandle, hold: bool) -> Result<(), String> {
    let shared = shared(&app)?;
    let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
    state.interaction_hold = hold;
    if !hold {
        state.ignore_blur_until = Some(Instant::now() + Duration::from_millis(350));
    }
    Ok(())
}
