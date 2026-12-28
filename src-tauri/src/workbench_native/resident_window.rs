//! A native, non-activating taskbar child. All calls run on the app UI thread.

use std::sync::OnceLock;
use tauri::{AppHandle, Manager};
use windows::{
    core::w,
    Win32::{
        Foundation::{
            GetLastError, SetLastError, COLORREF, ERROR_SUCCESS, HINSTANCE, HWND, LPARAM, LRESULT,
            POINT, RECT, SIZE, WPARAM,
        },
        Graphics::Gdi::*,
        System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentProcessId},
        UI::{
            Input::KeyboardAndMouse::{
                GetCapture, ReleaseCapture, SetCapture, TrackMouseEvent, TME_CANCEL, TME_HOVER,
                TME_LEAVE, TRACKMOUSEEVENT, TRACKMOUSEEVENT_FLAGS,
            },
            WindowsAndMessaging::*,
        },
    },
};

use super::Edge;
use crate::workbench_data::WorkbenchResidentSummary;

const CLASS_NAME: &str = "FlowHubResidentNative";
// winuser.h messages; TrackMouseEvent itself is in the enabled KeyboardAndMouse module.
const WM_MOUSEHOVER: u32 = 0x02A1;
const WM_MOUSELEAVE: u32 = 0x02A3;
static REGISTERED: OnceLock<Result<(), String>> = OnceLock::new();

#[derive(PartialEq, Eq)]
struct Summary {
    label: String,
    focus_active: bool,
}

struct ScaledResources {
    font: HFONT,
    icon_pen: HPEN,
}

impl ScaledResources {
    unsafe fn new(scale: f64) -> Result<Self, String> {
        let resources = Self {
            font: make_font(scale, 12.0, 600),
            icon_pen: CreatePen(
                PS_SOLID,
                (1.5 * scale).round().max(1.0) as i32,
                COLORREF(0x00FFFFFF),
            ),
        };
        if resources.font.0.is_null() || resources.icon_pen.0.is_null() {
            return Err("无法创建任务栏入口字体或画笔".into());
        }
        Ok(resources)
    }
}

impl Drop for ScaledResources {
    fn drop(&mut self) {
        unsafe {
            delete_objects(&[HGDIOBJ(self.font.0), HGDIOBJ(self.icon_pen.0)]);
        }
    }
}

struct Context {
    app: AppHandle,
    width: i32,
    height: i32,
    scale: f64,
    expanded: bool,
    suppressed: bool,
    edge: Edge,
    summary: Option<Summary>,
    pressed: bool,
    pointer_inside: bool,
    hover_pending: bool,
    scaled: ScaledResources,
    dark: bool,
}

impl Context {
    fn new(app: &AppHandle) -> Result<Self, String> {
        let context = unsafe {
            Self {
                app: app.clone(),
                width: 0,
                height: 0,
                scale: 1.0,
                expanded: false,
                suppressed: false,
                edge: Edge::Bottom,
                summary: None,
                pressed: false,
                pointer_inside: false,
                hover_pending: false,
                scaled: ScaledResources::new(1.0)?,
                dark: dark_theme(app),
            }
        };
        Ok(context)
    }
}

fn dark_theme(app: &AppHandle) -> bool {
    app.get_webview_window("quick-cards")
        .and_then(|window| window.theme().ok())
        == Some(tauri::Theme::Dark)
}

/// 投递到窗口线程重绘；不从设置命令线程访问绘制上下文。
pub(super) fn refresh_theme(hwnd: HWND) {
    unsafe {
        let _ = PostMessageW(Some(hwnd), WM_THEMECHANGED, WPARAM(0), LPARAM(0));
    }
}

unsafe fn delete_objects(objects: &[HGDIOBJ]) {
    for &object in objects {
        if !object.0.is_null() {
            let _ = DeleteObject(object);
        }
    }
}

unsafe fn make_font(scale: f64, size: f64, weight: i32) -> HFONT {
    CreateFontW(
        -(size * scale).round() as i32,
        0,
        0,
        0,
        weight,
        0,
        0,
        0,
        DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS,
        CLIP_DEFAULT_PRECIS,
        ANTIALIASED_QUALITY,
        DEFAULT_PITCH.0 as u32,
        w!("Microsoft YaHei UI"),
    )
}

pub(super) fn is_resident(hwnd: HWND) -> bool {
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return false;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != GetCurrentProcessId() {
            return false;
        }
        let mut name = [0u16; 64];
        let length = GetClassNameW(hwnd, &mut name);
        length > 0 && String::from_utf16_lossy(&name[..length as usize]) == CLASS_NAME
    }
}

pub(super) fn create(app: &AppHandle, parent: HWND) -> Result<HWND, String> {
    REGISTERED
        .get_or_init(|| unsafe {
            let instance = HINSTANCE(
                GetModuleHandleW(None)
                    .map_err(|e| format!("GetModuleHandleW: {e}"))?
                    .0,
            );
            let class = WNDCLASSW {
                // CS_OWNDC is incompatible with WS_EX_LAYERED.
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(window_proc),
                hInstance: instance,
                hCursor: LoadCursorW(None, IDC_ARROW).map_err(|e| format!("LoadCursorW: {e}"))?,
                lpszClassName: w!("FlowHubResidentNative"),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                Err(format!(
                    "RegisterClassW: {}",
                    windows::core::Error::from_win32()
                ))
            } else {
                Ok(())
            }
        })
        .clone()?;

    // WM_NCCREATE takes ownership. Earlier failures leave this Option responsible for cleanup.
    let mut context = Some(Box::new(Context::new(app)?));
    unsafe {
        let instance = HINSTANCE(
            GetModuleHandleW(None)
                .map_err(|e| format!("GetModuleHandleW: {e}"))?
                .0,
        );
        let hwnd = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED,
            w!("FlowHubResidentNative"),
            w!("FlowHub 快速卡片"),
            WS_CHILD | WS_CLIPSIBLINGS,
            0,
            0,
            1,
            1,
            Some(parent),
            None,
            Some(instance),
            Some((&mut context as *mut Option<Box<Context>>).cast()),
        )
        .map_err(|e| format!("CreateWindowExW: {e}"))?;
        Ok(hwnd)
    }
}

pub(super) fn update(
    hwnd: HWND,
    width: i32,
    height: i32,
    scale: f64,
    expanded: bool,
    edge: Edge,
    summary: Option<&WorkbenchResidentSummary>,
) -> Result<(), String> {
    if !is_resident(hwnd) {
        return Err("任务栏入口句柄不属于本应用".into());
    }
    if width <= 0 || height <= 0 || !scale.is_finite() || scale <= 0.0 {
        return Err("任务栏入口尺寸或缩放无效".into());
    }
    let summary = summary.map(|value| Summary {
        label: value.label.clone(),
        focus_active: value.focus_active,
    });
    unsafe {
        let context = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Context;
        if context.is_null() {
            return Err("任务栏入口上下文不可用".into());
        }
        let size_changed =
            (*context).width != width || (*context).height != height || (*context).scale != scale;
        let dark = dark_theme(&(*context).app);
        let content_changed = (*context).dark != dark
            || (*context).expanded != expanded
            || (*context).edge != edge
            || (*context).summary != summary;
        if !size_changed && !content_changed {
            return Ok(());
        }
        let scaled = if (*context).scale != scale {
            Some(ScaledResources::new(scale)?)
        } else {
            None
        };
        if let Some(scaled) = scaled {
            (*context).scaled = scaled;
        }
        (*context).width = width;
        (*context).height = height;
        (*context).scale = scale;
        (*context).expanded = expanded;
        (*context).suppressed = expanded;
        (*context).edge = edge;
        (*context).summary = summary;
        (*context).dark = dark;
        if expanded && (*context).hover_pending {
            (*context).hover_pending = false;
            cancel_hover(hwnd);
        }
        render(hwnd, &*context)?;
    }
    Ok(())
}

/// 面板接管视觉时保留 alpha=1 的原入口命中区，不能直接 hide 子窗口。
pub(super) fn set_suppressed(hwnd: HWND, suppressed: bool) -> Result<(), String> {
    if !is_resident(hwnd) {
        return Err("任务栏入口句柄不属于本应用".into());
    }
    unsafe {
        let context = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Context;
        if context.is_null() {
            return Err("任务栏入口上下文不可用".into());
        }
        (*context).suppressed = suppressed;
        (*context).expanded = suppressed;
        (*context).hover_pending = false;
        cancel_hover(hwnd);
        if !suppressed {
            (*context).pointer_inside = false;
        }
        render(hwnd, &*context)
    }
}

pub(super) fn hide(hwnd: HWND) -> Result<(), String> {
    if !is_resident(hwnd) {
        return Err("任务栏入口句柄不属于本应用".into());
    }
    unsafe {
        let context = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Context;
        if !context.is_null() {
            (*context).pressed = false;
            (*context).pointer_inside = false;
            (*context).hover_pending = false;
        }
        let _ = track_mouse(hwnd, TME_CANCEL | TME_HOVER | TME_LEAVE);
        if GetCapture() == hwnd {
            let _ = ReleaseCapture();
        }
        let _ = ShowWindow(hwnd, SW_HIDE);
    }
    Ok(())
}

pub(super) fn destroy(hwnd: HWND) -> Result<(), String> {
    if !is_resident(hwnd) {
        return Err("任务栏入口句柄不属于本应用".into());
    }
    unsafe { DestroyWindow(hwnd).map_err(|e| format!("DestroyWindow: {e}")) }
}

unsafe fn track_mouse(hwnd: HWND, flags: TRACKMOUSEEVENT_FLAGS) -> windows::core::Result<()> {
    TrackMouseEvent(&mut TRACKMOUSEEVENT {
        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
        dwFlags: flags,
        hwndTrack: hwnd,
        dwHoverTime: 300,
    })
}

unsafe fn cancel_hover(hwnd: HWND) {
    if let Err(error) = track_mouse(hwnd, TME_CANCEL | TME_HOVER) {
        log::warn!("[resident-native] cancel hover failed: {error}");
    }
}

unsafe fn inside_client(hwnd: HWND, position: LPARAM) -> bool {
    let x = position.0 as u16 as i16 as i32;
    let y = (position.0 >> 16) as u16 as i16 as i32;
    let mut rect = RECT::default();
    GetClientRect(hwnd, &mut rect).is_ok()
        && x >= rect.left
        && y >= rect.top
        && x < rect.right
        && y < rect.bottom
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == WM_NCCREATE {
        let create = &*(lparam.0 as *const CREATESTRUCTW);
        let pending = &mut *(create.lpCreateParams as *mut Option<Box<Context>>);
        let Some(context) = pending.take() else {
            return LRESULT(0);
        };
        let context = Box::into_raw(context);
        SetLastError(ERROR_SUCCESS);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, context as isize);
        if GetLastError() != ERROR_SUCCESS {
            drop(Box::from_raw(context));
            return LRESULT(0);
        }
        // Default non-client creation initializes the cached caption and native window state.
        let result = DefWindowProcW(hwnd, message, wparam, lparam);
        if result.0 == 0 && GetWindowLongPtrW(hwnd, GWLP_USERDATA) == context as isize {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            drop(Box::from_raw(context));
        }
        return result;
    }
    let context = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Context;
    if context.is_null() {
        return DefWindowProcW(hwnd, message, wparam, lparam);
    }
    match message {
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        WM_ERASEBKGND => LRESULT(1),
        WM_PAINT => {
            let mut paint = PAINTSTRUCT::default();
            let _ = BeginPaint(hwnd, &mut paint);
            let _ = EndPaint(hwnd, &paint);
            if let Err(error) = render(hwnd, &*context) {
                log::warn!("[resident-native] paint failed: {error}");
            }
            LRESULT(0)
        }
        WM_THEMECHANGED => {
            (*context).dark = dark_theme(&(*context).app);
            let _ = InvalidateRect(Some(hwnd), None, false);
            LRESULT(0)
        }
        WM_MOUSEMOVE => {
            if !(*context).pointer_inside {
                (*context).pointer_inside = true;
                let preview = !(*context).pressed && !(*context).expanded;
                (*context).hover_pending = preview;
                let flags = if preview {
                    TME_HOVER | TME_LEAVE
                } else {
                    TME_LEAVE
                };
                if let Err(error) = track_mouse(hwnd, flags) {
                    (*context).hover_pending = false;
                    log::warn!("[resident-native] mouse tracking failed: {error}");
                }
                let _ = InvalidateRect(Some(hwnd), None, false);
            }
            LRESULT(0)
        }
        WM_MOUSEHOVER => {
            let preview = (*context).hover_pending
                && (*context).pointer_inside
                && !(*context).pressed
                && !(*context).expanded;
            (*context).hover_pending = false;
            if preview {
                let app = (*context).app.clone();
                if let Err(error) = super::probe::select_trigger(&app, hwnd)
                    .and_then(|_| super::request_quick_cards(app, super::OpenSource::Hover))
                {
                    log::warn!("[resident-native] hover preview failed: {error}");
                }
            }
            LRESULT(0)
        }
        WM_MOUSELEAVE => {
            (*context).pointer_inside = false;
            (*context).hover_pending = false;
            let _ = InvalidateRect(Some(hwnd), None, false);
            LRESULT(0)
        }
        WM_LBUTTONDOWN => {
            if inside_client(hwnd, lparam) {
                (*context).pressed = true;
                (*context).pointer_inside = true;
                (*context).hover_pending = false;
                cancel_hover(hwnd);
                let _ = track_mouse(hwnd, TME_LEAVE);
                SetCapture(hwnd);
                let _ = InvalidateRect(Some(hwnd), None, false);
            }
            LRESULT(0)
        }
        WM_LBUTTONUP => {
            let clicked = (*context).pressed && inside_client(hwnd, lparam);
            let app = (*context).app.clone();
            (*context).pressed = false;
            if GetCapture() == hwnd {
                let _ = ReleaseCapture();
            }
            let _ = InvalidateRect(Some(hwnd), None, false);
            if clicked {
                log::debug!("[resident-native] click");
                if let Err(error) = super::probe::select_trigger(&app, hwnd)
                    .and_then(|_| super::toggle_quick_cards(app))
                {
                    log::warn!("[resident-native] click failed: {error}");
                }
            }
            LRESULT(0)
        }
        WM_CAPTURECHANGED | WM_CANCELMODE => {
            (*context).pressed = false;
            (*context).hover_pending = false;
            cancel_hover(hwnd);
            if message == WM_CANCELMODE && GetCapture() == hwnd {
                let _ = ReleaseCapture();
            }
            let _ = InvalidateRect(Some(hwnd), None, false);
            LRESULT(0)
        }
        WM_NCDESTROY => {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            let _ = track_mouse(hwnd, TME_CANCEL | TME_HOVER | TME_LEAVE);
            drop(Box::from_raw(context));
            DefWindowProcW(hwnd, message, wparam, lparam)
        }
        _ => DefWindowProcW(hwnd, message, wparam, lparam),
    }
}

unsafe fn draw_text(dc: HDC, text: &str, mut bounds: RECT) {
    if bounds.right > bounds.left {
        let mut text: Vec<u16> = text.encode_utf16().collect();
        DrawTextW(
            dc,
            &mut text,
            &mut bounds,
            DT_LEFT | DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX,
        );
    }
}

/// GDI 绘制白色灰度覆盖掩码，再转换为预乘 BGRA。
/// 胶囊透明处显示 Explorer 自己的材质；非零薄纱保留整个胶囊的鼠标命中。
unsafe fn render(hwnd: HWND, context: &Context) -> Result<(), String> {
    let (width, height) = (context.width, context.height);
    if width <= 0 || height <= 0 {
        return Ok(());
    }
    let dc = CreateCompatibleDC(None);
    if dc.0.is_null() {
        return Err("无法创建入口绘制上下文".into());
    }
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits = std::ptr::null_mut();
    let bitmap = match CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
        Ok(bitmap) => bitmap,
        Err(error) => {
            let _ = DeleteDC(dc);
            return Err(format!("无法创建入口像素缓冲：{error}"));
        }
    };
    let old_bitmap = SelectObject(dc, HGDIOBJ(bitmap.0));
    std::ptr::write_bytes(bits.cast::<u8>(), 0, (width * height * 4) as usize);
    let old_font = SelectObject(dc, HGDIOBJ(context.scaled.font.0));
    let old_pen = SelectObject(dc, HGDIOBJ(context.scaled.icon_pen.0));
    let old_brush = SelectObject(dc, GetStockObject(NULL_BRUSH));
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, COLORREF(0x00ffffff));
    let px = |value: f64| (value * context.scale).round() as i32;
    let with_text = width >= px(100.0);
    let (icon_x, icon_y, icon_size) =
        super::layout::resident_icon_layout(width, height, context.scale);
    for row in 0..2 {
        for col in 0..2 {
            let x = icon_x + col * px(9.0);
            let y = icon_y + row * px(9.0);
            let _ = RoundRect(dc, x, y, x + px(6.0), y + px(6.0), px(2.0), px(2.0));
        }
    }
    if with_text {
        let active_focus = context
            .summary
            .as_ref()
            .is_some_and(|summary| summary.focus_active);
        let label = if active_focus {
            context
                .summary
                .as_ref()
                .map(|summary| summary.label.as_str())
                .unwrap_or("专注中")
        } else {
            "快速卡片"
        };
        let arrow_x = width - px(21.0);
        let middle = height / 2;
        let (tip, ends) = match context.edge {
            Edge::Top => (middle + px(2.0), middle - px(2.0)),
            Edge::Bottom => (middle - px(2.0), middle + px(2.0)),
        };
        let _ = Polyline(
            dc,
            &[
                POINT {
                    x: arrow_x,
                    y: ends,
                },
                POINT {
                    x: arrow_x + px(4.0),
                    y: tip,
                },
                POINT {
                    x: arrow_x + px(8.0),
                    y: ends,
                },
            ],
        );
        draw_text(
            dc,
            label,
            RECT {
                left: icon_x + icon_size + px(10.0),
                top: 0,
                right: arrow_x - px(8.0),
                bottom: height,
            },
        );
    }
    let _ = GdiFlush();
    let pixels = std::slice::from_raw_parts_mut(bits.cast::<u32>(), (width * height) as usize);
    let base_alpha = if context.pressed {
        42
    } else if context.pointer_inside || context.expanded {
        28
    } else {
        12
    };
    for y in 0..height {
        for x in 0..width {
            let pixel = &mut pixels[(y * width + x) as usize];
            let coverage = ((*pixel & 255)
                .max((*pixel >> 8) & 255)
                .max((*pixel >> 16) & 255)) as u8;
            *pixel = if context.suppressed {
                composite_pixel(0, capsule_alpha(x, y, width, height, 1), context.dark)
            } else {
                composite_pixel(
                    coverage,
                    capsule_alpha(x, y, width, height, base_alpha),
                    context.dark,
                )
            };
        }
    }
    let size = SIZE {
        cx: width,
        cy: height,
    };
    let origin = POINT::default();
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    let result = UpdateLayeredWindow(
        hwnd,
        None,
        None,
        Some(&size),
        Some(dc),
        Some(&origin),
        COLORREF(0),
        Some(&blend),
        ULW_ALPHA,
    )
    .map_err(|error| format!("入口透明合成失败：{error}"));
    SelectObject(dc, old_brush);
    SelectObject(dc, old_pen);
    SelectObject(dc, old_font);
    SelectObject(dc, old_bitmap);
    let _ = DeleteObject(HGDIOBJ(bitmap.0));
    let _ = DeleteDC(dc);
    result
}

fn capsule_alpha(x: i32, y: i32, width: i32, height: i32, opacity: u8) -> u8 {
    let radius = height as f64 / 2.0;
    let dx = ((x as f64 + 0.5 - width as f64 / 2.0).abs() - (width - height) as f64 / 2.0).max(0.0);
    let dy = y as f64 + 0.5 - radius;
    let coverage = (radius - dx.hypot(dy) + 0.5).clamp(0.0, 1.0);
    (coverage * opacity as f64).round() as u8
}

fn composite_pixel(coverage: u8, base_alpha: u8, dark: bool) -> u32 {
    let foreground = coverage as u32;
    let background = (base_alpha as u32 * (255 - foreground) + 127) / 255;
    let alpha = foreground + background;
    let ink = if dark { 245 } else { 28 };
    let base = if dark { 255 } else { 0 };
    let channel = (foreground * ink + background * base + 127) / 255;
    (alpha << 24) | (channel << 16) | (channel << 8) | channel
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capsule_retains_hit_area_but_leaves_corners_transparent() {
        assert_eq!(capsule_alpha(0, 0, 236, 32, 12), 0);
        assert_eq!(capsule_alpha(118, 16, 236, 32, 12), 12);
    }

    #[test]
    fn antialias_pixels_are_premultiplied_and_theme_aware() {
        for dark in [false, true] {
            for coverage in [0, 64, 128, 255] {
                let pixel = composite_pixel(coverage, 12, dark);
                assert!(pixel & 255 <= pixel >> 24);
                assert!(pixel >> 24 >= 12);
            }
        }
        assert_eq!(composite_pixel(0, 0, true), 0);
        assert_eq!(composite_pixel(255, 12, false), 0xff1c1c1c);
        assert_eq!(composite_pixel(255, 12, true), 0xfff5f5f5);
    }
}
