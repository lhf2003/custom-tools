//! 独立监控窗。物理坐标持久化，移动结束后吸附工作区边缘。
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const LABEL: &str = "system-monitor";
const SETTING: &str = "system_monitor.window";

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Dock {
    #[default]
    Free,
    Left,
    Right,
    Top,
    Bottom,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct WindowState {
    pub compact: bool,
    pub pinned: bool,
    pub click_through: bool,
    pub dock: Dock,
    x: Option<i32>,
    y: Option<i32>,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            compact: false,
            pinned: true,
            click_through: false,
            dock: Dock::Free,
            x: None,
            y: None,
        }
    }
}

struct Shared {
    preferences: Mutex<WindowState>,
    opening: tokio::sync::Mutex<()>,
    ready: AtomicBool,
    configured: AtomicBool,
    wanted: AtomicBool,
    applying: AtomicBool,
    movement: AtomicU64,
}
struct MonitorWindow(Arc<Shared>);

pub fn init(app: &AppHandle) {
    let mut preferences = app
        .try_state::<crate::commands::settings::SettingsState>()
        .and_then(|s| {
            s.0.lock()
                .ok()
                .and_then(|m| m.get_setting(SETTING).ok().flatten())
        })
        .and_then(|value| serde_json::from_str::<WindowState>(&value).ok())
        .unwrap_or_default();
    // 启动和重新打开时总是恢复鼠标操作，避免不可操作的穿透窗口。
    preferences.click_through = false;
    app.manage(MonitorWindow(Arc::new(Shared {
        preferences: Mutex::new(preferences),
        opening: tokio::sync::Mutex::new(()),
        ready: AtomicBool::new(false),
        configured: AtomicBool::new(false),
        wanted: AtomicBool::new(false),
        applying: AtomicBool::new(false),
        movement: AtomicU64::new(0),
    })));
}

fn shared(app: &AppHandle) -> Result<Arc<Shared>, String> {
    app.try_state::<MonitorWindow>()
        .map(|s| s.0.clone())
        .ok_or_else(|| "监控窗口尚未初始化".into())
}

fn persist(app: &AppHandle, state: &WindowState) -> Result<(), String> {
    let settings = app
        .try_state::<crate::commands::settings::SettingsState>()
        .ok_or("设置尚未初始化")?;
    let json = serde_json::to_string(state).map_err(|e| e.to_string())?;
    settings
        .0
        .lock()
        .map_err(|_| "设置不可用")?
        .set_setting(SETTING, &json)
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn emit(app: &AppHandle, state: &WindowState) {
    let _ = app.emit("system-monitor:window-state", state);
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

fn placed(work: Rect, width: i32, height: i32, x: i32, y: i32, dock: Dock, margin: i32) -> Rect {
    let margin = margin
        .min((work.width - 1).max(0) / 2)
        .min((work.height - 1).max(0) / 2);
    let width = width.min(work.width - margin * 2).max(1);
    let height = height.min(work.height - margin * 2).max(1);
    let min_x = work.x + margin;
    let min_y = work.y + margin;
    let max_x = work.x + work.width - width - margin;
    let max_y = work.y + work.height - height - margin;
    Rect {
        x: match dock {
            Dock::Left => min_x,
            Dock::Right => max_x,
            _ => x.clamp(min_x, max_x),
        },
        y: match dock {
            Dock::Top => min_y,
            Dock::Bottom => max_y,
            _ => y.clamp(min_y, max_y),
        },
        width,
        height,
    }
}

fn nearest_edge(work: Rect, window: Rect, threshold: i32) -> Dock {
    [
        (window.x - work.x, Dock::Left),
        (work.x + work.width - window.x - window.width, Dock::Right),
        (window.y - work.y, Dock::Top),
        (
            work.y + work.height - window.y - window.height,
            Dock::Bottom,
        ),
    ]
    .into_iter()
    .map(|(distance, edge)| (distance.abs(), edge))
    .min_by_key(|(d, _)| *d)
    .filter(|(distance, _)| *distance <= threshold)
    .map(|(_, edge)| edge)
    .unwrap_or(Dock::Free)
}

fn apply(app: &AppHandle, window: &WebviewWindow, state: &mut WindowState) -> Result<(), String> {
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let monitor = state
        .x
        .zip(state.y)
        .and_then(|(x, y)| {
            monitors
                .iter()
                .find(|m| {
                    let p = m.position();
                    let size = m.size();
                    x >= p.x
                        && y >= p.y
                        && x < p.x + size.width as i32
                        && y < p.y + size.height as i32
                })
                .cloned()
        })
        .or(window.current_monitor().map_err(|e| e.to_string())?)
        .or(app.primary_monitor().map_err(|e| e.to_string())?)
        .ok_or("未找到可用显示器")?;
    let area = monitor.work_area();
    let work = Rect {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width as i32,
        height: area.size.height as i32,
    };
    let scale = monitor.scale_factor();
    let (w, h) = if state.compact {
        (360.0, 245.0)
    } else {
        (460.0, 730.0)
    };
    let rect = placed(
        work,
        (w * scale).round() as i32,
        (h * scale).round() as i32,
        state
            .x
            .unwrap_or(work.x + work.width - (w * scale) as i32 - 12),
        state.y.unwrap_or(work.y + (12.0 * scale) as i32),
        state.dock,
        (8.0 * scale).round() as i32,
    );
    let shared = shared(app)?;
    shared.applying.store(true, Ordering::Release);
    let result = (|| {
        window
            .set_size(PhysicalSize::new(rect.width as u32, rect.height as u32))
            .map_err(|e| e.to_string())?;
        window
            .set_position(PhysicalPosition::new(rect.x, rect.y))
            .map_err(|e| e.to_string())?;
        window
            .set_always_on_top(state.pinned)
            .map_err(|e| e.to_string())?;
        window
            .set_ignore_cursor_events(state.click_through)
            .map_err(|e| e.to_string())?;
        state.x = Some(rect.x);
        state.y = Some(rect.y);
        Ok(())
    })();
    shared.applying.store(false, Ordering::Release);
    result
}

fn moved(app: &AppHandle, position: PhysicalPosition<i32>) {
    let Ok(shared) = shared(app) else {
        return;
    };
    if shared.applying.load(Ordering::Acquire) {
        return;
    }
    if let Ok(mut state) = shared.preferences.lock() {
        // set_position 自己产生的 Moved 不触发新的吸附循环。
        if state.x == Some(position.x) && state.y == Some(position.y) {
            return;
        }
        state.x = Some(position.x);
        state.y = Some(position.y);
    }
    let revision = shared.movement.fetch_add(1, Ordering::AcqRel) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(450)).await;
        #[cfg(windows)]
        loop {
            if shared.movement.load(Ordering::Acquire) != revision {
                return;
            }
            use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
            if unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } >= 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if shared.movement.load(Ordering::Acquire) != revision {
            return;
        }
        let on_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if shared.movement.load(Ordering::Acquire) != revision {
                return;
            }
            #[cfg(windows)]
            {
                use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
                if unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } < 0 {
                    return;
                }
            }
            let result = (|| -> Result<(), String> {
                let window = on_main.get_webview_window(LABEL).ok_or("监控窗口不存在")?;
                let monitor = window
                    .current_monitor()
                    .map_err(|e| e.to_string())?
                    .ok_or("显示器不可用")?;
                let area = monitor.work_area();
                let position = window.outer_position().map_err(|e| e.to_string())?;
                let size = window.outer_size().map_err(|e| e.to_string())?;
                let work = Rect {
                    x: area.position.x,
                    y: area.position.y,
                    width: area.size.width as i32,
                    height: area.size.height as i32,
                };
                let rect = Rect {
                    x: position.x,
                    y: position.y,
                    width: size.width as i32,
                    height: size.height as i32,
                };
                let mut state = shared
                    .preferences
                    .lock()
                    .map_err(|_| "窗口状态不可用")?
                    .clone();
                state.dock =
                    nearest_edge(work, rect, (24.0 * monitor.scale_factor()).round() as i32);
                state.x = Some(position.x);
                state.y = Some(position.y);
                apply(&on_main, &window, &mut state)?;
                *shared.preferences.lock().map_err(|_| "窗口状态不可用")? = state.clone();
                persist(&on_main, &state)?;
                emit(&on_main, &state);
                Ok(())
            })();
            if let Err(error) = result {
                log::warn!("Monitor placement: {error}");
            }
        });
    });
}

#[cfg(windows)]
fn apply_acrylic_theme(window: &WebviewWindow, theme: tauri::Theme) {
    let tint = if theme == tauri::Theme::Dark {
        (30, 30, 33, 190)
    } else {
        (245, 247, 250, 190)
    };
    if let Err(error) = window_vibrancy::apply_acrylic(window, Some(tint)) {
        log::warn!("Monitor acrylic: {error}");
        return;
    }
    crate::window_theme::verify_backdrop(window, windows::Win32::Graphics::Dwm::DWMSBT_TRANSIENTWINDOW);
}

pub fn apply_theme(app: &AppHandle, mode: &str) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window
            .set_theme(crate::window_theme::preference(mode))
            .map_err(|error| error.to_string())?;
        #[cfg(windows)]
        apply_acrylic_theme(&window, window.theme().map_err(|error| error.to_string())?);
    }
    Ok(())
}

fn create(app: &AppHandle) -> Result<WebviewWindow, String> {
    let theme = crate::window_theme::saved_preference(app)?;
    let window =
        crate::native_popup::attach(WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("/system-monitor.html".into())), app, LABEL)
            .title("FlowHub 系统监控")
            .theme(theme)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .resizable(false)
            .focused(false)
            .inner_size(460.0, 730.0)
            .visible(false)
            .build()
            .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        apply_acrylic_theme(&window, window.theme().map_err(|error| error.to_string())?);
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
        };
        let preference = DWMWCP_ROUND;
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    &preference as *const _ as *const _,
                    std::mem::size_of_val(&preference) as u32,
                );
            }
        }
    }
    let app = app.clone();
    window.on_window_event(move |event| match event {
        #[cfg(windows)]
        tauri::WindowEvent::ThemeChanged(theme) => {
            if let Some(window) = app.get_webview_window(LABEL) {
                apply_acrylic_theme(&window, *theme);
            }
        }
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            if let Err(error) = hide_now(&app) {
                log::warn!("Monitor hide: {error}");
            }
        }
        tauri::WindowEvent::Moved(position) => moved(&app, *position),
        tauri::WindowEvent::ScaleFactorChanged { .. } => {
            let on_main = app.clone();
            let _ = app.run_on_main_thread(move || {
                let result = (|| -> Result<(), String> {
                    let shared = shared(&on_main)?;
                    if shared.applying.load(Ordering::Acquire) {
                        return Ok(());
                    }
                    let window = on_main.get_webview_window(LABEL).ok_or("监控窗口不存在")?;
                    let mut state = shared
                        .preferences
                        .lock()
                        .map_err(|_| "窗口状态不可用")?
                        .clone();
                    apply(&on_main, &window, &mut state)?;
                    *shared.preferences.lock().map_err(|_| "窗口状态不可用")? = state.clone();
                    persist(&on_main, &state)?;
                    emit(&on_main, &state);
                    Ok(())
                })();
                if let Err(error) = result {
                    log::warn!("Monitor scale change: {error}");
                }
            });
        }
        _ => {}
    });
    Ok(window)
}

#[tauri::command]
pub async fn show_system_monitor(app: AppHandle) -> Result<(), String> {
    let shared = shared(&app)?;
    shared.wanted.store(true, Ordering::Release);
    let _opening = shared.opening.lock().await;
    if !shared.wanted.load(Ordering::Acquire) {
        return Ok(());
    }
    // WebView2 build 不能在 Windows 主线程事件回调内执行，保持在异步命令线程。
    if app.get_webview_window(LABEL).is_none() {
        shared.configured.store(false, Ordering::Release);
        create(&app)?;
    }
    on_main(app, show_now).await
}

// 所有 IPC 窗口修改排队到同一主线程；ready 不会先于尺寸配置完成。
async fn on_main<T: Send + 'static>(
    app: AppHandle,
    action: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = sender.send(action(&handle));
    })
    .map_err(|e| e.to_string())?;
    receiver.await.map_err(|_| "窗口操作已取消".to_string())?
}

fn show_now(app: &AppHandle) -> Result<(), String> {
    let shared = shared(app)?;
    if !shared.wanted.load(Ordering::Acquire) {
        return Ok(());
    }
    let window = app.get_webview_window(LABEL).ok_or("监控窗口未创建")?;
    let mut state = shared
        .preferences
        .lock()
        .map_err(|_| "窗口状态不可用")?
        .clone();
    state.click_through = false;
    apply(app, &window, &mut state)?;
    *shared.preferences.lock().map_err(|_| "窗口状态不可用")? = state.clone();
    persist(app, &state)?;
    emit(app, &state);
    shared.configured.store(true, Ordering::Release);
    super::runtime::set_visible(app, true);
    if shared.ready.load(Ordering::Acquire) {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn system_monitor_ready(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("仅监控窗口可发送就绪通知".into());
    }
    on_main(app, move |app| {
        let shared = shared(app)?;
        shared.ready.store(true, Ordering::Release);
        if shared.wanted.load(Ordering::Acquire) && shared.configured.load(Ordering::Acquire) {
            window.show().map_err(|e| e.to_string())?;
            window.set_focus().map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn hide_system_monitor(app: AppHandle) -> Result<(), String> {
    on_main(app, hide_now).await
}

fn hide_now(app: &AppHandle) -> Result<(), String> {
    crate::native_popup::close_owner(app, LABEL);
    shared(app)?.wanted.store(false, Ordering::Release);
    if let Some(window) = app.get_webview_window(LABEL) {
        window.hide().map_err(|e| e.to_string())?;
    }
    super::runtime::set_visible(app, false);
    Ok(())
}

#[tauri::command]
pub fn get_system_monitor_window_state(app: AppHandle) -> Result<WindowState, String> {
    Ok(shared(&app)?
        .preferences
        .lock()
        .map_err(|_| "窗口状态不可用")?
        .clone())
}

#[tauri::command]
pub async fn set_system_monitor_window(
    app: AppHandle,
    compact: Option<bool>,
    pinned: Option<bool>,
    click_through: Option<bool>,
    dock: Option<Dock>,
) -> Result<WindowState, String> {
    on_main(app, move |app| {
        let shared = shared(app)?;
        shared.movement.fetch_add(1, Ordering::AcqRel);
        let mut state = shared
            .preferences
            .lock()
            .map_err(|_| "窗口状态不可用")?
            .clone();
        if let Some(value) = compact {
            state.compact = value;
        }
        if let Some(value) = pinned {
            state.pinned = value;
        }
        if let Some(value) = click_through {
            state.click_through = value;
        }
        if let Some(value) = dock {
            state.dock = value;
        }
        let window = app.get_webview_window(LABEL).ok_or("监控窗口未打开")?;
        apply(app, &window, &mut state)?;
        *shared.preferences.lock().map_err(|_| "窗口状态不可用")? = state.clone();
        persist(app, &state)?;
        emit(app, &state);
        Ok(state)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_position_is_clamped_to_negative_monitor_work_area() {
        let work = Rect {
            x: -1920,
            y: 48,
            width: 1920,
            height: 1032,
        };
        assert_eq!(
            placed(work, 460, 730, 5000, -500, Dock::Free, 8),
            Rect {
                x: -468,
                y: 56,
                width: 460,
                height: 730
            }
        );
    }
    #[test]
    fn dock_and_small_work_area_keep_every_pixel_accessible() {
        let work = Rect {
            x: 0,
            y: 0,
            width: 320,
            height: 240,
        };
        assert_eq!(
            placed(work, 460, 730, -500, 2000, Dock::Right, 8),
            Rect {
                x: 8,
                y: 8,
                width: 304,
                height: 224
            }
        );
        assert_eq!(
            placed(
                Rect {
                    x: 0,
                    y: 0,
                    width: 1,
                    height: 1
                },
                460,
                730,
                0,
                0,
                Dock::Bottom,
                8
            )
            .width,
            1
        );
    }
    #[test]
    fn dragging_away_releases_dock() {
        let work = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        assert_eq!(
            nearest_edge(
                work,
                Rect {
                    x: 8,
                    y: 150,
                    width: 460,
                    height: 730
                },
                24
            ),
            Dock::Left
        );
        assert_eq!(
            nearest_edge(
                work,
                Rect {
                    x: 400,
                    y: 150,
                    width: 460,
                    height: 730
                },
                24
            ),
            Dock::Free
        );
    }
}
