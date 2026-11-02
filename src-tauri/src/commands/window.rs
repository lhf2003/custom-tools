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
pub(crate) fn position_window_at_top(window: &tauri::WebviewWindow) -> Result<(), String> {
    let Some(monitor) = crate::get_monitor_at_cursor(window.app_handle()) else {
        return window.center().map_err(|error| error.to_string());
    };
    let scale = window.scale_factor().map_err(|error| error.to_string())?;
    let size = window.outer_size().map_err(|error| error.to_string())?;
    let position = launcher_position(
        monitor.work_area(),
        monitor.scale_factor(),
        size.to_logical(scale),
    );
    window
        .set_position(position)
        .map_err(|error| error.to_string())
}

fn launcher_position(
    work_area: &tauri::PhysicalRect<i32, u32>,
    target_scale: f64,
    window: tauri::LogicalSize<f64>,
) -> tauri::PhysicalPosition<i32> {
    let size = window.to_physical::<u32>(target_scale);
    let free_x = work_area.size.width.saturating_sub(size.width);
    let free_y = work_area.size.height.saturating_sub(size.height);
    let top_inset = (100.0 * target_scale).round() as u32;
    tauri::PhysicalPosition::new(
        work_area.position.x + (free_x / 2) as i32,
        work_area.position.y + top_inset.min(free_y) as i32,
    )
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
    crate::native_popup::close_owner(&app_handle, "main");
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
            crate::native_popup::close_owner(&app_handle, "main");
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centers_resized_launcher_on_negative_origin_monitor_at_target_dpi() {
        let work_area = tauri::PhysicalRect {
            position: tauri::PhysicalPosition::new(-2560, -300),
            size: tauri::PhysicalSize::new(2560, 1400),
        };
        let size_on_first_screen = tauri::PhysicalSize::new(1125_u32, 625);
        let at = launcher_position(&work_area, 1.75, size_on_first_screen.to_logical(1.25));
        assert_eq!(at, tauri::PhysicalPosition::new(-2068, -125));
    }

    #[test]
    fn keeps_top_edge_in_work_area_when_window_is_larger_than_target() {
        let work_area = tauri::PhysicalRect {
            position: tauri::PhysicalPosition::new(1920, 40),
            size: tauri::PhysicalSize::new(1280, 680),
        };
        let at = launcher_position(&work_area, 2.0, tauri::LogicalSize::new(900.0, 500.0));
        assert_eq!(at, work_area.position);
    }
}
