//! 原生窗口复用应用主题模式，并回读 DWM 属性验证材质请求。

use tauri::{AppHandle, Manager, Theme};

pub fn preference(mode: &str) -> Option<Theme> {
    match mode {
        "light" => Some(Theme::Light),
        "dark" | "orange-sea" => Some(Theme::Dark),
        _ => None,
    }
}

pub fn saved_preference(app: &AppHandle) -> Result<Option<Theme>, String> {
    let state = app.state::<crate::commands::settings::SettingsState>();
    let settings = state.0.lock().map_err(|error| error.to_string())?;
    Ok(preference(&settings.get_settings().theme))
}

pub fn apply_main(app: &AppHandle, mode: &str) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        window
            .set_theme(preference(mode))
            .map_err(|error| error.to_string())?;
        #[cfg(windows)]
        apply_main_acrylic(&window);
    }
    Ok(())
}

#[cfg(windows)]
pub fn apply_main_acrylic(window: &tauri::WebviewWindow) {
    if let Err(error) = window_vibrancy::apply_acrylic(window, None) {
        log::warn!("Launcher acrylic unavailable: {error}");
        return;
    }
    verify_backdrop(
        window,
        windows::Win32::Graphics::Dwm::DWMSBT_TRANSIENTWINDOW,
    );
}

/// window-vibrancy 未检查现代 DWM 调用的 HRESULT，需回读实际属性。
/// 成功仅记 debug；属性正确不代表未被网页背景或系统节能策略遮蔽。
#[cfg(windows)]
pub fn verify_backdrop(
    window: &tauri::WebviewWindow,
    expected: windows::Win32::Graphics::Dwm::DWM_SYSTEMBACKDROP_TYPE,
) {
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_USE_IMMERSIVE_DARK_MODE,
    };

    let result = (|| -> Result<(i32, i32), String> {
        let hwnd = window.hwnd().map_err(|error| error.to_string())?;
        let mut backdrop = 0i32;
        let mut dark = 0i32;
        unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE,
                &mut backdrop as *mut _ as *mut core::ffi::c_void,
                std::mem::size_of_val(&backdrop) as u32,
            )
            .map_err(|error| error.to_string())?;
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &mut dark as *mut _ as *mut core::ffi::c_void,
                std::mem::size_of_val(&dark) as u32,
            )
            .map_err(|error| error.to_string())?;
        }
        Ok((backdrop, dark))
    })();

    match result {
        Ok((backdrop, dark)) if backdrop == expected.0 => log::debug!(
            "Native material verified: window={} backdrop={backdrop} dark={dark}",
            window.label()
        ),
        Ok((backdrop, dark)) => log::warn!(
            "Native material mismatch: window={} expected={} actual={backdrop} dark={dark}",
            window.label(),
            expected.0
        ),
        Err(error) => log::warn!(
            "Native material verification failed: window={} error={error}",
            window.label()
        ),
    }
}
