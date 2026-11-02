//! A native, non-activating taskbar child. All calls run on the app UI thread.

use std::sync::OnceLock;
use tauri::AppHandle;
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
const INK: COLORREF = COLORREF(0x002A2522);
// winuser.h messages; TrackMouseEvent itself is in the enabled KeyboardAndMouse module.
const WM_MOUSEHOVER: u32 = 0x02A1;
const WM_MOUSELEAVE: u32 = 0x02A3;
static REGISTERED: OnceLock<Result<(), String>> = OnceLock::new();

#[derive(PartialEq, Eq)]
struct Summary {
    label: String,
    item_count: usize,
    focus_active: bool,
}

struct ScaledResources {
    font: HFONT,
    count_font: HFONT,
    icon_pen: HPEN,
    arrow_pen: HPEN,
}

impl ScaledResources {
    unsafe fn new(scale: f64) -> Result<Self, String> {
        let resources = Self {
            font: make_font(scale, 12.0, 600),
            count_font: make_font(scale, 11.0, 400),
            icon_pen: CreatePen(
                PS_SOLID,
                (1.5 * scale).round().max(1.0) as i32,
                COLORREF(0x00FFFFFF),
            ),
            arrow_pen: CreatePen(PS_SOLID, (1.5 * scale).round().max(1.0) as i32, INK),
        };
        if resources.font.0.is_null()
            || resources.count_font.0.is_null()
            || resources.icon_pen.0.is_null()
            || resources.arrow_pen.0.is_null()
        {
            return Err("无法创建任务栏入口字体或画笔".into());
        }
        Ok(resources)
    }
}

impl Drop for ScaledResources {
    fn drop(&mut self) {
        unsafe {
            delete_objects(&[
                HGDIOBJ(self.font.0),
                HGDIOBJ(self.count_font.0),
                HGDIOBJ(self.icon_pen.0),
                HGDIOBJ(self.arrow_pen.0),
            ]);
        }
    }
}

struct Context {
    app: AppHandle,
    width: i32,
    height: i32,
    scale: f64,
    expanded: bool,
    edge: Edge,
    summary: Option<Summary>,
    pressed: bool,
    pointer_inside: bool,
    hover_pending: bool,
    scaled: ScaledResources,
    background: HBRUSH,
    hover_background: HBRUSH,
    pressed_background: HBRUSH,
    mark: HBRUSH,
    focus_dot: HBRUSH,
    outline: HPEN,
    divider: HPEN,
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
                edge: Edge::Bottom,
                summary: None,
                pressed: false,
                pointer_inside: false,
                hover_pending: false,
                scaled: ScaledResources::new(1.0)?,
                background: CreateSolidBrush(COLORREF(0x00FAF7F4)),
                hover_background: CreateSolidBrush(COLORREF(0x00FFFCFA)),
                pressed_background: CreateSolidBrush(COLORREF(0x00F9F0EA)),
                mark: CreateSolidBrush(COLORREF(0x00302924)),
                focus_dot: CreateSolidBrush(COLORREF(0x00C8BD8A)),
                outline: CreatePen(PS_SOLID, 1, COLORREF(0x00FFFFFF)),
                divider: CreatePen(PS_SOLID, 1, COLORREF(0x00E1DAD5)),
            }
        };
        if context.background.0.is_null()
            || context.hover_background.0.is_null()
            || context.pressed_background.0.is_null()
            || context.mark.0.is_null()
            || context.focus_dot.0.is_null()
            || context.outline.0.is_null()
            || context.divider.0.is_null()
        {
            return Err("无法创建任务栏入口绘制资源".into());
        }
        Ok(context)
    }
}

impl Drop for Context {
    fn drop(&mut self) {
        unsafe {
            delete_objects(&[
                HGDIOBJ(self.background.0),
                HGDIOBJ(self.hover_background.0),
                HGDIOBJ(self.pressed_background.0),
                HGDIOBJ(self.mark.0),
                HGDIOBJ(self.focus_dot.0),
                HGDIOBJ(self.outline.0),
                HGDIOBJ(self.divider.0),
            ]);
        }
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
        CLEARTYPE_QUALITY,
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
            w!("FlowHub 常驻入口"),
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
        if let Err(error) = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA) {
            let _ = DestroyWindow(hwnd);
            return Err(format!("SetLayeredWindowAttributes: {error}"));
        }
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
        item_count: value.item_count,
        focus_active: value.focus_active,
    });
    unsafe {
        let context = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Context;
        if context.is_null() {
            return Err("任务栏入口上下文不可用".into());
        }
        let size_changed =
            (*context).width != width || (*context).height != height || (*context).scale != scale;
        let content_changed = (*context).expanded != expanded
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
        if size_changed {
            // The OS takes ownership only when SetWindowRgn succeeds.
            let diameter = (16.0 * scale).round() as i32;
            let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter);
            if region.0.is_null() {
                return Err("无法创建任务栏入口圆角区域".into());
            }
            if SetWindowRgn(hwnd, Some(region), false) == 0 {
                let error = windows::core::Error::from_win32();
                let _ = DeleteObject(HGDIOBJ(region.0));
                return Err(format!("SetWindowRgn: {error}"));
            }
        }
        if let Some(scaled) = scaled {
            (*context).scaled = scaled;
        }
        (*context).width = width;
        (*context).height = height;
        (*context).scale = scale;
        (*context).expanded = expanded;
        (*context).edge = edge;
        (*context).summary = summary;
        if expanded && (*context).hover_pending {
            (*context).hover_pending = false;
            cancel_hover(hwnd);
        }
        let _ = InvalidateRect(Some(hwnd), None, false);
    }
    Ok(())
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
            paint(hwnd, &*context);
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
                if let Err(error) = super::show_workbench(app, Some(false)) {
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
                if let Err(error) = super::toggle_workbench(app) {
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

unsafe fn paint(hwnd: HWND, context: &Context) {
    let mut paint = PAINTSTRUCT::default();
    let dc = BeginPaint(hwnd, &mut paint);
    let mut rect = RECT::default();
    if !dc.0.is_null() && GetClientRect(hwnd, &mut rect).is_ok() {
        let px = |value: f64| (value * context.scale).round() as i32;
        let background = if context.pressed {
            context.pressed_background
        } else if context.pointer_inside || context.expanded {
            context.hover_background
        } else {
            context.background
        };
        FillRect(dc, &rect, background);
        let old_brush = SelectObject(dc, HGDIOBJ(background.0));
        let old_pen = SelectObject(dc, HGDIOBJ(context.outline.0));
        let old_font = SelectObject(dc, HGDIOBJ(context.scaled.font.0));
        let old_mode = SetBkMode(dc, TRANSPARENT);
        let old_color = SetTextColor(dc, INK);
        let _ = RoundRect(dc, 0, 0, rect.right, rect.bottom, px(16.0), px(16.0));

        let with_text = rect.right >= px(100.0);
        let full = rect.right >= px(200.0);
        let mark_size = px(25.0);
        let mark_x = if with_text {
            px(9.0)
        } else {
            (rect.right - mark_size) / 2
        };
        let mark_y = (rect.bottom - mark_size) / 2;
        SelectObject(dc, HGDIOBJ(context.mark.0));
        SelectObject(dc, GetStockObject(NULL_PEN));
        let _ = RoundRect(
            dc,
            mark_x,
            mark_y,
            mark_x + mark_size,
            mark_y + mark_size,
            px(12.0),
            px(12.0),
        );
        SelectObject(dc, GetStockObject(NULL_BRUSH));
        SelectObject(dc, HGDIOBJ(context.scaled.icon_pen.0));
        let icon_x = mark_x + (mark_size - px(15.0)) / 2;
        let icon_y = mark_y + (mark_size - px(15.0)) / 2;
        for row in 0..2 {
            for col in 0..2 {
                let x = icon_x + col * px(9.0);
                let y = icon_y + row * px(9.0);
                let _ = RoundRect(dc, x, y, x + px(6.0), y + px(6.0), px(2.0), px(2.0));
            }
        }
        if context
            .summary
            .as_ref()
            .is_some_and(|value| value.focus_active)
        {
            SelectObject(dc, HGDIOBJ(context.focus_dot.0));
            SelectObject(dc, GetStockObject(NULL_PEN));
            let _ = Ellipse(
                dc,
                mark_x + mark_size - px(5.0),
                mark_y + mark_size - px(5.0),
                mark_x + mark_size,
                mark_y + mark_size,
            );
        }

        if with_text {
            let arrow_left = rect.right - px(23.0);
            let middle = rect.bottom / 2;
            let (tip, ends) = match context.edge {
                Edge::Top => (middle + px(2.0), middle - px(2.0)),
                Edge::Bottom => (middle - px(2.0), middle + px(2.0)),
            };
            SelectObject(dc, HGDIOBJ(context.scaled.arrow_pen.0));
            let _ = Polyline(
                dc,
                &[
                    POINT {
                        x: arrow_left + px(3.0),
                        y: ends,
                    },
                    POINT {
                        x: arrow_left + px(7.0),
                        y: tip,
                    },
                    POINT {
                        x: arrow_left + px(11.0),
                        y: ends,
                    },
                ],
            );
            let mut text_right = arrow_left - px(9.0);
            if full {
                SelectObject(dc, HGDIOBJ(context.scaled.count_font.0));
                let count = context
                    .summary
                    .as_ref()
                    .map(|value| value.item_count.to_string())
                    .unwrap_or_else(|| "—".into());
                let count_text: Vec<u16> = count.encode_utf16().collect();
                let mut size = SIZE::default();
                let _ = GetTextExtentPoint32W(dc, &count_text, &mut size);
                let count_width = size.cx.clamp(px(8.0), px(36.0));
                let count_left = text_right - count_width;
                let box_left = count_left - px(20.0);
                let divider_x = box_left - px(8.0);
                SelectObject(dc, HGDIOBJ(context.divider.0));
                let _ = MoveToEx(dc, divider_x, px(9.0), None);
                let _ = LineTo(dc, divider_x, rect.bottom - px(9.0));
                SelectObject(dc, HGDIOBJ(context.scaled.arrow_pen.0));
                let _ = Polyline(
                    dc,
                    &[
                        POINT {
                            x: box_left,
                            y: middle - px(3.0),
                        },
                        POINT {
                            x: box_left + px(6.0),
                            y: middle - px(6.0),
                        },
                        POINT {
                            x: box_left + px(12.0),
                            y: middle - px(3.0),
                        },
                        POINT {
                            x: box_left + px(12.0),
                            y: middle + px(4.0),
                        },
                        POINT {
                            x: box_left + px(6.0),
                            y: middle + px(7.0),
                        },
                        POINT {
                            x: box_left,
                            y: middle + px(4.0),
                        },
                        POINT {
                            x: box_left,
                            y: middle - px(3.0),
                        },
                        POINT {
                            x: box_left + px(6.0),
                            y: middle,
                        },
                        POINT {
                            x: box_left + px(12.0),
                            y: middle - px(3.0),
                        },
                    ],
                );
                let _ = MoveToEx(dc, box_left + px(6.0), middle, None);
                let _ = LineTo(dc, box_left + px(6.0), middle + px(7.0));
                draw_text(
                    dc,
                    &count,
                    RECT {
                        left: count_left,
                        top: 0,
                        right: text_right,
                        bottom: rect.bottom,
                    },
                );
                text_right = divider_x - px(9.0);
                SelectObject(dc, HGDIOBJ(context.scaled.font.0));
            }
            let label = context
                .summary
                .as_ref()
                .map(|value| value.label.as_str())
                .unwrap_or("暂不可用");
            draw_text(
                dc,
                label,
                RECT {
                    left: mark_x + mark_size + px(9.0),
                    top: 0,
                    right: text_right,
                    bottom: rect.bottom,
                },
            );
        }
        SetTextColor(dc, old_color);
        SetBkMode(dc, BACKGROUND_MODE(old_mode as u32));
        SelectObject(dc, old_font);
        SelectObject(dc, old_brush);
        SelectObject(dc, old_pen);
    }
    let _ = EndPaint(hwnd, &paint);
}
