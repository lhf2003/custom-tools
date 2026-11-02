use tauri::{Emitter, Manager};

/// Open the existing launcher independently of the workbench window.
#[tauri::command]
pub fn show_launcher(app_handle: tauri::AppHandle) -> Result<(), String> {
    crate::show_main_window(&app_handle);
    app_handle
        .emit_to("main", "launcher:show", ())
        .map_err(|error| error.to_string())
}

/// Route a workbench action through the main window's existing view registry.
#[tauri::command]
pub async fn workbench_open_main_view(
    app_handle: tauri::AppHandle,
    view: String,
) -> Result<(), String> {
    if view == "system-monitor" {
        return crate::system_monitor::window::show_system_monitor(app_handle).await;
    }
    crate::show_main_window(&app_handle);
    app_handle
        .emit_to("main", "workbench:open-view", view)
        .map_err(|error| error.to_string())
}

/// Position window at top of screen with padding on the monitor with cursor
fn position_window_at_top(window: &tauri::WebviewWindow) -> Result<(), String> {
    const TOP_PADDING: i32 = 100;
    const WINDOW_WIDTH: i32 = 800;

    // 获取鼠标所在的显示器
    let app_handle = window.app_handle();
    let target_monitor = crate::get_monitor_at_cursor(app_handle);

    if let Some(monitor) = target_monitor {
        let monitor_pos = monitor.position();
        let monitor_size = monitor.size();
        let scale_factor = monitor.scale_factor();

        // 修复：将逻辑像素宽度转换为物理像素
        let window_width_physical = (WINDOW_WIDTH as f64 * scale_factor) as i32;

        // 计算窗口居中位置（水平居中，顶部偏移）
        let x = monitor_pos.x + (monitor_size.width as i32 - window_width_physical) / 2;
        let y = monitor_pos.y + TOP_PADDING;

        window
            .set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }))
            .map_err(|e| e.to_string())?;
    } else {
        // 回退到默认居中
        window.center().map_err(|e| e.to_string())?;
    }

    Ok(())
}

/// Show and focus the main window (positioned at top, not centered)
#[tauri::command]
pub async fn show_window(app_handle: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app_handle.get_webview_window("main") {
        position_window_at_top(&window)?;
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        crate::emit_window_shown(&app_handle);
    }
    Ok(())
}

/// Hide the main window
#[tauri::command]
pub async fn hide_window(app_handle: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app_handle.get_webview_window("main") {
        window.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Toggle window visibility (position at top when showing)
#[tauri::command]
pub async fn toggle_window(app_handle: tauri::AppHandle) -> Result<bool, String> {
    if let Some(window) = app_handle.get_webview_window("main") {
        let is_visible = window.is_visible().map_err(|e| e.to_string())?;
        if is_visible {
            window.hide().map_err(|e| e.to_string())?;
            Ok(false)
        } else {
            position_window_at_top(&window)?;
            window.show().map_err(|e| e.to_string())?;
            window.set_focus().map_err(|e| e.to_string())?;
            crate::emit_window_shown(&app_handle);
            Ok(true)
        }
    } else {
        Err("Main window not found".to_string())
    }
}

/// Resize the window to specified dimensions
/// If width is not provided, defaults to 800px
#[tauri::command]
pub async fn resize_window(
    app_handle: tauri::AppHandle,
    height: u32,
    width: Option<u32>,
) -> Result<(), String> {
    let target_width = width.unwrap_or(800) as f64;
    if let Some(window) = app_handle.get_webview_window("main") {
        window
            .set_size(tauri::Size::Logical(tauri::LogicalSize {
                width: target_width,
                height: height as f64,
            }))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 显式挂起/恢复失焦隐藏（首启引导教学期间使用）。
/// 内存态不落盘：进程退出自然复位，不会污染用户的 hide_on_blur 设置。
#[tauri::command]
pub fn set_blur_hold(state: tauri::State<'_, crate::WindowFocusState>, hold: bool) {
    state.set_blur_hold(hold);
}
