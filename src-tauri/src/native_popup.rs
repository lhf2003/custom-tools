//! Same-origin window.open children: React portals keep state/callbacks in the owner,
//! while each transient surface gets its own transparent HWND and Desktop Acrylic.
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{
    webview::NewWindowResponse, AppHandle, Emitter, Manager, WebviewWindow, WebviewWindowBuilder,
};

#[derive(Default)]
pub struct PopupState(Mutex<HashMap<String, Entry>>);
struct Entry {
    owner: String,
    shown: bool,
}

pub fn has_popup(app: &AppHandle, owner: &str) -> bool {
    app.state::<PopupState>()
        .0
        .lock()
        .unwrap()
        .values()
        .any(|p| p.owner == owner)
}

// NewWindowRequested needs the focus policy before the React portal is mounted.
fn keeps_owner_focus(id: &str) -> bool {
    id.starts_with("native-popup-context-")
}

fn valid_id(id: &str) -> bool {
    id.starts_with("native-popup-")
        && id.len() <= 80
        && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

pub fn attach<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
    app: &AppHandle,
    owner: &str,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let app = app.clone();
    let owner = owner.to_string();
    builder.on_new_window(move |url, features| {
        // Never turn arbitrary target=_blank links into privileged app windows.
        let id = url.fragment().unwrap_or_default();
        if url.scheme() != "about" || url.path() != "blank" || !valid_id(id) {
            return NewWindowResponse::Deny;
        }
        let mut registered = false;
        let result = (|| -> Result<WebviewWindow, String> {
            let parent = app.get_webview_window(&owner).ok_or("弹窗所属窗口不存在")?;
            {
                let state = app.state::<PopupState>();
                let mut entries = state.0.lock().unwrap();
                if entries.contains_key(id) {
                    return Err("弹窗标识已存在".into());
                }
                entries.insert(
                    id.into(),
                    Entry {
                        owner: owner.clone(),
                        shown: false,
                    },
                );
                registered = true;
            }
            let window = WebviewWindowBuilder::new(
                &app,
                id,
                tauri::WebviewUrl::External("about:blank".parse().unwrap()),
            )
            .window_features(features)
            .title("FlowHub 菜单")
            .decorations(false)
            .transparent(true)
            .shadow(true)
            .skip_taskbar(true)
            .resizable(false)
            .focusable(!keeps_owner_focus(id))
            .focused(false)
            .visible(false)
            .inner_size(240.0, 200.0)
            .theme(crate::window_theme::saved_preference(&app)?)
            .owner(&parent)
            .map_err(|e| e.to_string())?
            .build()
            .map_err(|e| e.to_string())?;
            // The React owner may unmount while WebView2 is still constructing.
            if !app.state::<PopupState>().0.lock().unwrap().contains_key(id) {
                let _ = window.destroy();
                return Err("菜单创建已取消".into());
            }
            apply_material(&window)?;
            let app_event = app.clone();
            let id_event = id.to_string();
            window.on_window_event(move |event| match event {
                tauri::WindowEvent::Focused(false) => {
                    let shown = app_event
                        .state::<PopupState>()
                        .0
                        .lock()
                        .unwrap()
                        .get(&id_event)
                        .is_some_and(|p| p.shown);
                    if shown {
                        close(&app_event, &id_event, false);
                    }
                }
                tauri::WindowEvent::Destroyed => {
                    close(&app_event, &id_event, false);
                }
                tauri::WindowEvent::ThemeChanged(_) => {
                    if let Some(w) = app_event.get_webview_window(&id_event) {
                        let _ = apply_material(&w);
                    }
                }
                _ => {}
            });
            let watchdog_app = app.clone();
            let watchdog_id = id.to_string();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(8)).await;
                let abandoned = watchdog_app
                    .state::<PopupState>()
                    .0
                    .lock()
                    .unwrap()
                    .get(&watchdog_id)
                    .is_some_and(|entry| !entry.shown);
                if abandoned {
                    close(&watchdog_app, &watchdog_id, false);
                }
            });
            Ok(window)
        })();
        match result {
            Ok(window) => NewWindowResponse::Create { window },
            Err(error) => {
                if registered {
                    close(&app, id, false);
                }
                log::error!("Native popup creation failed: {error}");
                NewWindowResponse::Deny
            }
        }
    })
}

fn apply_material(window: &WebviewWindow) -> Result<(), String> {
    window_vibrancy::apply_acrylic(window, None).map_err(|e| e.to_string())?;
    crate::window_theme::verify_backdrop(
        window,
        windows::Win32::Graphics::Dwm::DWMSBT_TRANSIENTWINDOW,
    );
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUNDSMALL,
    };
    let corner = DWMWCP_ROUNDSMALL;
    unsafe {
        DwmSetWindowAttribute(
            window.hwnd().map_err(|e| e.to_string())?,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const _ as *const _,
            std::mem::size_of_val(&corner) as u32,
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn check_owner(app: &AppHandle, caller: &WebviewWindow, id: &str) -> Result<(), String> {
    match app.state::<PopupState>().0.lock().unwrap().get(id) {
        Some(entry) if entry.owner == caller.label() => Ok(()),
        _ => Err("弹窗已关闭或不属于当前窗口".into()),
    }
}

#[tauri::command]
pub async fn native_popup_wait(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("无效的弹窗标识".into());
    }
    for _ in 0..100 {
        if app.get_webview_window(&id).is_some() {
            return check_owner(&app, &window, &id);
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    Err("原生菜单打开超时".into())
}

#[derive(Deserialize)]
pub struct PopupLayout {
    x: f64,
    y: f64,
    top: f64,
    width: f64,
    height: f64,
    right_aligned: bool,
}
#[derive(Serialize)]
pub struct PopupSize {
    width: f64,
    height: f64,
}

// All inputs are CSS pixels relative to the owner's client area. Clamp in physical
// desktop coordinates so negative monitor origins and per-monitor DPI stay valid.
#[tauri::command]
pub async fn native_popup_layout(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    layout: PopupLayout,
) -> Result<PopupSize, String> {
    check_owner(&app, &window, &id)?;
    if [layout.x, layout.y, layout.top, layout.width, layout.height]
        .iter()
        .any(|n| !n.is_finite())
        || layout.width <= 0.0
        || layout.height <= 0.0
    {
        return Err("无效的弹窗尺寸".into());
    }
    let popup = app.get_webview_window(&id).ok_or("弹窗已关闭")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let origin = window.inner_position().map_err(|e| e.to_string())?;
    let ax = origin.x + (layout.x * scale).round() as i32;
    let ay = origin.y + (layout.y * scale).round() as i32;
    // Use the anchor's interior, not its lower/right edge which may sit just
    // outside a monitor at the desktop boundary.
    let anchor_y = origin.y as f64 + (layout.y + layout.top) * 0.5 * scale;
    let monitor = window
        .monitor_from_point((ax - i32::from(layout.right_aligned)) as f64, anchor_y)
        .map_err(|e| e.to_string())?
        .ok_or("无法确定弹窗所在屏幕")?;
    let area = monitor.work_area();
    let target_scale = monitor.scale_factor();
    let w = (layout.width.min(1200.0) * target_scale)
        .ceil()
        .min(area.size.width as f64) as u32;
    let h = (layout.height.min(1600.0) * target_scale)
        .ceil()
        .min(area.size.height as f64) as u32;
    let x = if layout.right_aligned {
        ax - w as i32
    } else {
        ax
    };
    let above = origin.y + (layout.top * scale).round() as i32 - h as i32;
    let y = if ay + h as i32 > area.position.y + area.size.height as i32 && above >= area.position.y
    {
        above
    } else {
        ay
    };
    let (x, y) = clamp_position(
        x,
        y,
        w,
        h,
        area.position.x,
        area.position.y,
        area.size.width,
        area.size.height,
    );
    popup
        .set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    popup
        .set_size(tauri::PhysicalSize::new(w, h))
        .map_err(|e| e.to_string())?;
    Ok(PopupSize {
        width: w as f64 / target_scale,
        height: h as f64 / target_scale,
    })
}

#[allow(clippy::too_many_arguments)]
fn clamp_position(
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    left: i32,
    top: i32,
    width: u32,
    height: u32,
) -> (i32, i32) {
    (
        x.clamp(left, left + width.saturating_sub(w) as i32),
        y.clamp(top, top + height.saturating_sub(h) as i32),
    )
}

#[tauri::command]
pub async fn native_popup_show(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<(), String> {
    check_owner(&app, &window, &id)?;
    let popup = app.get_webview_window(&id).ok_or("弹窗已关闭")?;
    if keeps_owner_focus(&id) {
        // A context menu takes pointer input while its owner keeps the keyboard
        // and active Acrylic. Showing via SW_SHOW would activate the new HWND.
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
        };
        unsafe {
            SetWindowPos(
                popup.hwnd().map_err(|e| e.to_string())?,
                None,
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_SHOWWINDOW,
            )
        }
        .map_err(|e| e.to_string())?;
    } else {
        popup.show().map_err(|e| e.to_string())?;
        popup.set_focus().map_err(|e| e.to_string())?;
    }
    if let Some(entry) = app.state::<PopupState>().0.lock().unwrap().get_mut(&id) {
        entry.shown = true;
    }
    Ok(())
}

#[tauri::command]
pub async fn native_popup_close(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    restore_focus: bool,
) -> Result<(), String> {
    if !app
        .state::<PopupState>()
        .0
        .lock()
        .unwrap()
        .contains_key(&id)
    {
        return Ok(());
    }
    check_owner(&app, &window, &id)?;
    close(&app, &id, restore_focus);
    Ok(())
}

#[derive(Clone, Serialize)]
struct ClosingPointer {
    x: f64,
    y: f64,
}

#[derive(Clone, Serialize)]
struct ClosedEvent {
    id: String,
    pointer: Option<ClosingPointer>,
}

fn closing_pointer(app: &AppHandle, owner: &str) -> Option<ClosingPointer> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    if unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } >= 0 {
        return None;
    }
    let (x, y) = crate::get_cursor_pos()?;
    let parent = app.get_webview_window(owner)?;
    let position = parent.inner_position().ok()?;
    let scale = parent.scale_factor().ok()?;
    Some(ClosingPointer {
        x: (x - position.x) as f64 / scale,
        y: (y - position.y) as f64 / scale,
    })
}

fn close(app: &AppHandle, id: &str, restore: bool) {
    let entry = app.state::<PopupState>().0.lock().unwrap().remove(id);
    let Some(entry) = entry else {
        return;
    };
    if restore && !keeps_owner_focus(id) {
        if let Some(parent) = app.get_webview_window(&entry.owner) {
            let _ = parent.set_focus();
        }
    }
    let pointer = if !restore && entry.shown {
        closing_pointer(app, &entry.owner)
    } else {
        None
    };
    let _ = app.emit_to(
        &entry.owner,
        "native-popup:closed",
        ClosedEvent {
            id: id.into(),
            pointer,
        },
    );
    if let Some(popup) = app.get_webview_window(id) {
        let _ = popup.destroy();
    }
    // The owner's blur was held while its popup was focused. Re-evaluate only
    // after Windows finishes activating the clicked window; never steal focus.
    if !restore && entry.shown {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if has_popup(&app, &entry.owner) {
                return;
            }
            if let Some(parent) = app.get_webview_window(&entry.owner) {
                if parent.is_focused().unwrap_or(false) {
                    return;
                }
                let hide = if entry.owner == "main" {
                    let held = app
                        .try_state::<crate::WindowFocusState>()
                        .is_some_and(|s| s.is_blur_held());
                    !held
                        && app
                            .state::<crate::commands::settings::SettingsState>()
                            .0
                            .lock()
                            .unwrap()
                            .should_hide_on_blur()
                } else if entry.owner == "translate-toast" {
                    !app.state::<crate::translate::TranslateToastPinned>()
                        .0
                        .load(std::sync::atomic::Ordering::Relaxed)
                } else {
                    false
                };
                if hide {
                    let _ = parent.hide();
                }
            }
        });
    }
}

pub fn apply_theme(app: &AppHandle, mode: &str) {
    let ids: Vec<_> = app
        .state::<PopupState>()
        .0
        .lock()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    for id in ids {
        if let Some(window) = app.get_webview_window(&id) {
            let _ = window.set_theme(crate::window_theme::preference(mode));
            let _ = apply_material(&window);
        }
    }
}

pub fn close_owner(app: &AppHandle, owner: &str) {
    let ids: Vec<_> = app
        .state::<PopupState>()
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, entry)| entry.owner == owner)
        .map(|(id, _)| id.clone())
        .collect();
    for id in ids {
        close(app, &id, false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn popup_ids_cannot_name_an_existing_app_window() {
        assert!(valid_id("native-popup-123-abc"));
        for id in ["main", "native-popup-/main", "native-popup-../main", ""] {
            assert!(!valid_id(id));
        }
    }
    #[test]
    fn clamps_to_work_area_including_negative_monitor_coordinates() {
        assert_eq!(
            clamp_position(-50, 1000, 400, 300, -1920, -200, 1920, 1080),
            (-400, 580)
        );
        assert_eq!(
            clamp_position(-3000, -500, 400, 300, -1920, -200, 1920, 1080),
            (-1920, -200)
        );
    }
}
