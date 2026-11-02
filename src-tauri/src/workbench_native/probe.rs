use super::*;
use std::ffi::c_void;
use windows::core::{w, Interface};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, ScreenToClient, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::HiDpi::{
    GetDpiForWindow, GetWindowDpiAwarenessContext, SetThreadDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, FindWindowW, GetCursorPos, GetParent, GetWindow, GetWindowRect, IsWindowVisible,
    SetWindowPos, GW_HWNDPREV, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE,
    SWP_SHOWWINDOW,
};

/// 快速卡片的悬停预览及失焦收起共用跨窗口指针判断，允许跨越入口与面板的间隔。
pub(super) fn start_hover_monitor(
    app: AppHandle,
    shared: Arc<Mutex<Shared>>,
    stop: Arc<AtomicBool>,
) {
    if let Err(error) = std::thread::Builder::new()
        .name("workbench-hover".into())
        .spawn(move || {
            let _dpi = unsafe { DpiContext::new(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
            let mut outside_since: Option<Instant> = None;
            let pending = Arc::new(AtomicBool::new(false));
            while !stop.load(Ordering::Acquire) {
                let (visible, closing, armed, grace, revision) = shared
                    .lock()
                    .map(|state| {
                        (
                            state.quick_window.visible,
                            state.motion.phase == motion::Phase::Closing,
                            state.reopen_armed,
                            state
                                .ignore_blur_until
                                .is_some_and(|until| Instant::now() < until),
                            state.motion.revision,
                        )
                    })
                    .unwrap_or((false, false, false, false, 0));
                let outside = if visible {
                    pointer_outside(&shared)
                } else {
                    None
                };
                if closing && outside == Some(true) {
                    if let Ok(mut state) = shared.lock() {
                        state.reopen_armed = true;
                    }
                }
                let reopen = visible && closing && armed && outside == Some(false);
                let dismiss = if visible && !closing && !grace && outside == Some(true) {
                    outside_since.get_or_insert_with(Instant::now).elapsed()
                        >= Duration::from_millis(350)
                } else {
                    outside_since = None;
                    false
                };
                if (reopen || dismiss) && !pending.swap(true, Ordering::AcqRel) {
                    let app_main = app.clone();
                    let shared_main = shared.clone();
                    let pending_main = pending.clone();
                    if app
                        .run_on_main_thread(move || {
                            if shared_main
                                .lock()
                                .map(|state| state.motion.revision != revision)
                                .unwrap_or(true)
                            {
                                pending_main.store(false, Ordering::Release);
                                return;
                            }
                            let outside = pointer_outside(&shared_main);
                            let (visible, closing, armed, grace) = shared_main
                                .lock()
                                .map(|state| {
                                    (
                                        state.quick_window.visible,
                                        state.motion.phase == motion::Phase::Closing,
                                        state.reopen_armed,
                                        state
                                            .ignore_blur_until
                                            .is_some_and(|until| Instant::now() < until),
                                    )
                                })
                                .unwrap_or((false, false, false, false));
                            if visible && closing && armed && outside == Some(false) {
                                let _ = request_quick_cards(app_main.clone(), OpenSource::Hover);
                            } else if visible && !closing && !grace && outside == Some(true) {
                                let _ = begin_quick_cards_close(&app_main, true);
                            }
                            pending_main.store(false, Ordering::Release);
                        })
                        .is_err()
                    {
                        break;
                    }
                    outside_since = None;
                }
                std::thread::sleep(Duration::from_millis(if closing {
                    16
                } else if visible {
                    40
                } else {
                    100
                }));
            }
        })
    {
        log::error!("Unable to start workbench hover monitor: {error}");
    }
}

fn pointer_outside(shared: &Arc<Mutex<Shared>>) -> Option<bool> {
    let (handle, source, destination, edge) = {
        let state = shared.lock().ok()?;
        (
            state.quick_cards_handle,
            state.motion.source,
            state.motion.destination,
            state.motion.edge,
        )
    };
    let mut cursor = POINT::default();
    let mut current = RECT::default();
    unsafe {
        GetCursorPos(&mut cursor).ok()?;
        GetWindowRect(HWND(handle as *mut c_void), &mut current).ok()?;
    }
    let inside = |r: PixelRect| {
        cursor.x >= r.x && cursor.x < r.right() && cursor.y >= r.y && cursor.y < r.bottom()
    };
    let (top, bottom) = if edge == Edge::Bottom {
        (destination.bottom(), source.y)
    } else {
        (source.bottom(), destination.y)
    };
    let bridge = PixelRect {
        x: source.x,
        y: top,
        width: source.width,
        height: (bottom - top).max(0),
    };
    Some(
        ![source, destination, rect(current), bridge]
            .into_iter()
            .any(inside),
    )
}

struct Snapshot {
    parent: isize,
    bar: PixelRect,
    work_area: PixelRect,
    edge: Edge,
    scale: f64,
    placement: Option<(PixelRect, Density)>,
}

struct DpiContext(DPI_AWARENESS_CONTEXT);
impl DpiContext {
    unsafe fn new(context: DPI_AWARENESS_CONTEXT) -> Self {
        Self(unsafe { SetThreadDpiAwarenessContext(context) })
    }
}
impl Drop for DpiContext {
    fn drop(&mut self) {
        if !self.0 .0.is_null() {
            unsafe {
                SetThreadDpiAwarenessContext(self.0);
            }
        }
    }
}

struct ComApartment;
impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe {
            CoUninitialize();
        }
    }
}

pub(super) fn start(app: AppHandle, shared: Arc<Mutex<Shared>>, stop: Arc<AtomicBool>) {
    let report_app = app.clone();
    let report_shared = shared.clone();
    if let Err(error) = std::thread::Builder::new()
        .name("workbench-taskbar-probe".into())
        .spawn(move || {
            if let Err(error) = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() } {
                schedule(&app, &shared, Err(format!("任务栏检测初始化失败：{error}")));
                return;
            }
            let _com = ComApartment;
            let automation: IUIAutomation2 =
                match unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) } {
                    Ok(value) => value,
                    Err(error) => {
                        schedule(&app, &shared, Err(format!("无法读取任务栏布局：{error}")));
                        return;
                    }
                };
            // UIA 在独立 MTA 线程调用，超时不会阻塞 Tauri 主线程。
            unsafe {
                let _ = automation.SetConnectionTimeout(500);
                let _ = automation.SetTransactionTimeout(500);
            }
            let queued = Arc::new(AtomicBool::new(false));
            let mut summary_error: Option<String> = None;
            while !stop.load(Ordering::Acquire) {
                let (enabled, resident_handle) = shared
                    .lock()
                    .map(|s| (s.status.enabled, s.resident_handle))
                    .unwrap_or((false, 0));
                if enabled && !queued.swap(true, Ordering::AcqRel) {
                    let result = sample(&automation, resident_handle);
                    // Only read the count and timer row off the UI thread; no file previews.
                    let summary = if result.is_ok() {
                        let result = app
                            .try_state::<crate::db::DatabaseState>()
                            .ok_or_else(|| "数据库尚未初始化".to_string())
                            .and_then(|db| crate::workbench_data::resident_summary(&db.0));
                        match result {
                            Ok(value) => {
                                summary_error = None;
                                Some(value)
                            }
                            Err(error) => {
                                if summary_error.as_ref() != Some(&error) {
                                    log::warn!("Unable to read resident summary: {error}");
                                    summary_error = Some(error);
                                }
                                None
                            }
                        }
                    } else {
                        None
                    };
                    let app_main = app.clone();
                    let shared_main = shared.clone();
                    let queued_main = queued.clone();
                    let stop_main = stop.clone();
                    if app
                        .run_on_main_thread(move || {
                            if !stop_main.load(Ordering::Acquire) {
                                apply(&app_main, &shared_main, result, summary.as_ref());
                            }
                            queued_main.store(false, Ordering::Release);
                        })
                        .is_err()
                    {
                        break;
                    }
                }
                // 分段等待使关闭/退出及时生效；不对 UI 线程做阻塞探测。
                for _ in 0..5 {
                    if stop.load(Ordering::Acquire) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        })
    {
        log::error!("Unable to start taskbar monitor: {error}");
        schedule(
            &report_app,
            &report_shared,
            Err("任务栏监视线程启动失败".into()),
        );
    }
}

fn schedule(app: &AppHandle, shared: &Arc<Mutex<Shared>>, result: Result<Snapshot, String>) {
    let on_main = app.clone();
    let shared = shared.clone();
    let _ = app.run_on_main_thread(move || apply(&on_main, &shared, result, None));
}

fn rect(rect: RECT) -> PixelRect {
    PixelRect {
        x: rect.left,
        y: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
    }
}

fn sample(automation: &IUIAutomation2, resident_handle: isize) -> Result<Snapshot, String> {
    unsafe {
        let _dpi = DpiContext::new(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let parent =
            FindWindowW(w!("Shell_TrayWnd"), None).map_err(|_| "未找到 Windows 主任务栏")?;
        if !IsWindowVisible(parent).as_bool() {
            return Err("任务栏暂时不可见".into());
        }
        let mut bar_rect = RECT::default();
        GetWindowRect(parent, &mut bar_rect).map_err(|e| format!("无法读取任务栏位置：{e}"))?;
        let bar = rect(bar_rect);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(
            MonitorFromWindow(parent, MONITOR_DEFAULTTONEAREST),
            &mut info,
        )
        .as_bool()
        {
            return Err("无法读取任务栏所在显示器".into());
        }
        let monitor = rect(info.rcMonitor);
        let work_area = rect(info.rcWork);
        let dpi = GetDpiForWindow(parent);
        if dpi == 0 || bar.width <= 0 || bar.height <= 0 {
            return Err("任务栏几何数据无效".into());
        }
        let scale = dpi as f64 / 96.0;
        // 自动隐藏时 Shell_TrayWnd 可能仍 Visible，但绝大部分已移出屏幕。
        let visible_height = bar.bottom().min(monitor.bottom()) - bar.y.max(monitor.y);
        if visible_height < bar.height - 2 {
            return Err("任务栏已自动隐藏".into());
        }
        if bar.height > bar.width {
            return Err("当前入口支持顶部或底部任务栏".into());
        }
        let edge = if (bar.y - monitor.y).abs() <= 2 {
            Edge::Top
        } else if (bar.bottom() - monitor.bottom()).abs() <= 2 {
            Edge::Bottom
        } else {
            return Err("任务栏尚未停靠到屏幕边缘".into());
        };
        let notification = FindWindowExW(Some(parent), None, w!("TrayNotifyWnd"), None)
            .map_err(|_| "无法确认系统通知区位置")?;
        let mut notification_rect = RECT::default();
        GetWindowRect(notification, &mut notification_rect)
            .map_err(|_| "无法读取系统通知区位置")?;
        let notification_rect = rect(notification_rect);
        if notification_rect.width <= 0 || notification_rect.height <= 0 {
            return Err("系统通知区尚未就绪".into());
        }
        let root = automation
            .ElementFromHandle(parent)
            .map_err(|e| format!("任务栏布局读取失败：{e}"))?;
        let cache = automation.CreateCacheRequest().map_err(|e| e.to_string())?;
        for property in [
            UIA_BoundingRectanglePropertyId,
            UIA_ControlTypePropertyId,
            UIA_IsOffscreenPropertyId,
            UIA_ProcessIdPropertyId,
            UIA_AutomationIdPropertyId,
            UIA_ClassNamePropertyId,
            UIA_NativeWindowHandlePropertyId,
        ] {
            cache.AddProperty(property).map_err(|e| e.to_string())?;
        }
        cache
            .SetTreeScope(TreeScope_Subtree)
            .map_err(|e| e.to_string())?;
        cache
            .SetAutomationElementMode(AutomationElementMode_None)
            .map_err(|e| e.to_string())?;
        cache
            .SetTreeFilter(&automation.RawViewCondition().map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        let cached_root = root
            .BuildUpdatedCache(&cache)
            .map_err(|e| format!("任务栏按钮检测失败：{e}"))?;
        let mut occupied = vec![notification_rect];
        let mut has_task_controls = false;
        let own_pid = std::process::id() as i32;
        let mut pending = vec![cached_root];
        let mut count = 0;
        while let Some(element) = pending.pop() {
            count += 1;
            if count > 512 {
                return Err("任务栏布局超出可安全识别范围".into());
            }
            // WebView2 可能由独立进程提供 UIA 节点；按原生宿主剪掉整棵自有子树。
            if (resident_handle != 0
                && element
                    .CachedNativeWindowHandle()
                    .map_err(|e| e.to_string())?
                    .0 as isize
                    == resident_handle)
                || element.CachedProcessId().map_err(|e| e.to_string())? == own_pid
            {
                continue;
            }
            // UIA 对已缓存但为空的子集合返回 S_OK + null；Rust 的非空接口投影不能表达它。
            let mut children_raw = std::ptr::null_mut();
            (Interface::vtable(&element).GetCachedChildren)(
                Interface::as_raw(&element),
                &mut children_raw,
            )
            .ok()
            .map_err(|e| e.to_string())?;
            if !children_raw.is_null() {
                let children = IUIAutomationElementArray::from_raw(children_raw);
                for index in 0..children.Length().map_err(|e| e.to_string())? {
                    pending.push(children.GetElement(index).map_err(|e| e.to_string())?);
                }
            }
            if element
                .CachedIsOffscreen()
                .map_err(|e| e.to_string())?
                .as_bool()
            {
                continue;
            }
            let kind = element.CachedControlType().map_err(|e| e.to_string())?;
            if ![
                UIA_ButtonControlTypeId,
                UIA_CheckBoxControlTypeId,
                UIA_ComboBoxControlTypeId,
                UIA_EditControlTypeId,
                UIA_HyperlinkControlTypeId,
                UIA_MenuItemControlTypeId,
                UIA_RadioButtonControlTypeId,
                UIA_SliderControlTypeId,
                UIA_TabItemControlTypeId,
            ]
            .contains(&kind)
            {
                continue;
            }
            let bounds = rect(
                element
                    .CachedBoundingRectangle()
                    .map_err(|e| e.to_string())?,
            );
            if bounds.width <= 0
                || bounds.height <= 0
                || bounds.bottom() <= bar.y
                || bounds.y >= bar.bottom()
            {
                continue;
            }
            let id = element
                .CachedAutomationId()
                .map_err(|e| e.to_string())?
                .to_string();
            let class = element
                .CachedClassName()
                .map_err(|e| e.to_string())?
                .to_string();
            if id == "StartButton" || class.contains("TaskListButtonAutomationPeer") {
                has_task_controls = true;
            }
            occupied.push(bounds);
        }
        if !has_task_controls {
            return Err("无法确认实际应用按钮边界，已隐藏常驻入口".into());
        }
        // Explorer 在 UIA 调用期间可能重启；失效快照不可用于创建/移动窗口。
        ensure_current_taskbar(parent)?;
        Ok(Snapshot {
            parent: parent.0 as isize,
            bar,
            work_area,
            edge,
            scale,
            placement: layout::resident_rect(bar, &occupied, scale),
        })
    }
}

fn apply(
    app: &AppHandle,
    shared: &Arc<Mutex<Shared>>,
    sample: Result<Snapshot, String>,
    summary: Option<&crate::workbench_data::WorkbenchResidentSummary>,
) {
    let enabled = shared.lock().map(|s| s.status.enabled).unwrap_or(false);
    if !enabled {
        return;
    }
    let previous = match shared.lock() {
        Ok(s) => s.status.clone(),
        Err(_) => return,
    };
    let result = apply_snapshot(app, shared, sample, summary);
    if let Err(reason) = result {
        let handle = shared.lock().map(|s| s.resident_handle).unwrap_or(0);
        let hwnd = HWND(handle as *mut c_void);
        if resident_window::is_resident(hwnd) {
            let _ = resident_window::hide(hwnd);
        }
        if let Ok(mut state) = shared.lock() {
            state.status.available = false;
            state.status.reason = Some(reason);
            state.status.bounds = None;
        }
    }
    let status = match shared.lock() {
        Ok(s) => s.status.clone(),
        Err(_) => return,
    };
    if status != previous {
        if status.available {
            let parent = shared.lock().map(|s| s.parent).unwrap_or(0);
            log::info!("Resident placement parent={parent:#x} edge={:?} density={:?} scale={} bounds={:?} taskbar={:?}", status.edge, status.density, status.scale_factor, status.bounds, status.taskbar_bounds);
        } else {
            log::info!(
                "Resident unavailable: {}",
                status.reason.as_deref().unwrap_or("unknown")
            );
        }
        emit_placement(app, &status);
    }
}

fn ensure_current_taskbar(parent: HWND) -> Result<(), String> {
    // IsWindow 只能判断句柄存在，无法排除 Explorer 重启后句柄被其他窗口复用。
    if unsafe { FindWindowW(w!("Shell_TrayWnd"), None) }.ok() != Some(parent) {
        return Err("任务栏身份已变化，等待重新检测".into());
    }
    Ok(())
}

fn apply_snapshot(
    app: &AppHandle,
    shared: &Arc<Mutex<Shared>>,
    sample: Result<Snapshot, String>,
    summary: Option<&crate::workbench_data::WorkbenchResidentSummary>,
) -> Result<(), String> {
    let snapshot = match sample {
        Ok(value) => value,
        Err(error) => {
            let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
            state.work_area = None;
            state.status.taskbar_bounds = None;
            state.status.edge = None;
            return Err(error);
        }
    };
    let parent = HWND(snapshot.parent as *mut c_void);
    ensure_current_taskbar(parent)?;
    {
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        state.work_area = Some(snapshot.work_area);
        state.status.taskbar_bounds = Some(snapshot.bar);
        state.status.edge = Some(snapshot.edge);
        state.status.scale_factor = snapshot.scale;
    }
    let (bounds, density) = snapshot.placement.ok_or("任务栏没有足够的安全空闲空间")?;
    let existing = HWND(
        shared
            .lock()
            .map_err(|_| "工作台状态不可用")?
            .resident_handle as *mut c_void,
    );
    let reusable = resident_window::is_resident(existing)
        && unsafe { GetParent(existing).ok() } == Some(parent);
    let hwnd = if reusable {
        existing
    } else {
        if resident_window::is_resident(existing) {
            resident_window::destroy(existing)?;
        }
        ensure_current_taskbar(parent)?;
        // 独立原生子窗口承接任务栏输入，工作台仍使用原有 WebView。
        let _dpi = unsafe { DpiContext::new(GetWindowDpiAwarenessContext(parent)) };
        let hwnd = resident_window::create(app, parent)?;
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        state.parent = snapshot.parent;
        state.resident_handle = hwnd.0 as isize;
        hwnd
    };
    let (geometry_changed, was_available) = {
        let state = shared.lock().map_err(|_| "工作台状态不可用")?;
        (
            !reusable || state.status.bounds != Some(bounds),
            state.status.available,
        )
    };
    if geometry_changed || !was_available {
        ensure_current_taskbar(parent)?;
        let mut position = POINT {
            x: bounds.x,
            y: bounds.y,
        };
        if !unsafe { ScreenToClient(parent, &mut position).as_bool() } {
            return Err("任务栏坐标转换失败".into());
        }
        unsafe {
            SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                position.x,
                position.y,
                bounds.width,
                bounds.height,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
            )
        }
        .map_err(|e| format!("任务栏入口布局失败：{e}"))?;
    }
    let (expanded, reposition_quick_cards) = {
        let mut state = shared.lock().map_err(|_| "工作台状态不可用")?;
        state.status.bounds = Some(bounds);
        state.status.density = density;
        state.status.available = true;
        state.status.reason = None;
        state.caption = summary
            .filter(|value| value.focus_active)
            .map(|value| value.label.clone())
            .unwrap_or_else(|| "快速卡片".into());
        (state.quick_window.visible, state.quick_window.visible)
    };
    resident_window::update(
        hwnd,
        bounds.width,
        bounds.height,
        snapshot.scale,
        expanded,
        snapshot.edge,
        summary,
    )?;
    {
        // Explorer's full-width XAML sibling can clip every pixel of this
        // WS_CLIPSIBLINGS child even while UIA and mouse hit testing see it.
        // Restore only our child's sibling order; never activate or move it.
        if unsafe { GetWindow(hwnd, GW_HWNDPREV) }.is_ok() {
            ensure_current_taskbar(parent)?;
            unsafe {
                SetWindowPos(
                    hwnd,
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                )
            }
            .map_err(|e| format!("任务栏入口显示层级调整失败：{e}"))?;
        }
    }
    if reposition_quick_cards {
        update_quick_cards_placement(app)?;
    }
    Ok(())
}
