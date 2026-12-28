//! Native smoke test against the frontend and real hardware collector.
//! Start `npm run dev` on localhost:1420, then from src-tauri:
//! `cargo rustc --example system_monitor_smoke -- -C link-arg=/MANIFEST:EMBED -C link-arg=/MANIFESTINPUT:windows-app-manifest.xml`
//! `./target/debug/examples/system_monitor_smoke.exe`
//! Uses a separate identifier, an isolated SQLite database, and no singleton plugin.
use flowhub_lib::{
    commands::settings::SettingsState,
    settings::SettingsManager,
    system_monitor::{self, runtime, window},
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Manager, State};

#[derive(Clone, Debug, Deserialize, Serialize)]
struct PageEvidence {
    hardware_cards: usize,
    live: bool,
    compact: bool,
    error_count: usize,
}
struct PageReport(Mutex<Option<PageEvidence>>);

#[tauri::command]
fn smoke_page_report(report: PageEvidence, state: State<PageReport>) {
    *state.0.lock().unwrap() = Some(report);
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let created = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    let temp_root = std::env::temp_dir().canonicalize()?;
    let data_dir = temp_root.join(format!(
        "FlowHub-monitor-smoke-{}-{created}",
        std::process::id()
    ));
    std::fs::create_dir(&data_dir)?;
    // The override is process-local; no existing FlowHub WebView profile is used.
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", data_dir.join("webview2"));
    let database = data_dir.join("smoke.sqlite");
    rusqlite::Connection::open(&database)?
        .execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);")?;
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "com.flowhub.monitor-smoke".into();
    context.config_mut().app.windows.clear();
    let result = Arc::new(Mutex::new(None::<Result<(), String>>));
    let watchdog_result = result.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(90));
        if watchdog_result.lock().unwrap().is_none() {
            eprintln!("Native smoke timed out; terminating this isolated test process.");
            std::process::exit(3);
        }
    });
    let scenario_result = result.clone();
    let app = tauri::Builder::default()
        .manage(SettingsState(Mutex::new(SettingsManager::new(
            database.to_string_lossy().into_owned(),
        ))))
        .manage(PageReport(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            runtime::get_system_monitor_snapshot,
            runtime::retry_system_monitor,
            runtime::start_system_monitor_fps,
            runtime::stop_system_monitor_fps,
            window::show_system_monitor,
            window::hide_system_monitor,
            window::get_system_monitor_window_state,
            window::set_system_monitor_window,
            window::system_monitor_ready,
            smoke_page_report,
        ])
        .setup(move |app| {
            system_monitor::init(app.handle());
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let outcome = scenario(handle.clone()).await;
                eprintln!("NATIVE_MONITOR_SMOKE_RESULT={outcome:?}");
                *scenario_result.lock().unwrap() = Some(outcome);
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)?;
    app.run_return(|handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            system_monitor::shutdown(handle);
        }
    });
    // Only delete the uniquely named directory created above, never application data.
    let resolved = data_dir.canonicalize()?;
    if resolved.parent() == Some(temp_root.as_path())
        && resolved
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("FlowHub-monitor-smoke-"))
    {
        // WebView2 can release its profile handles shortly after the window closes.
        let mut retries = 0;
        loop {
            match std::fs::remove_dir_all(&resolved) {
                Ok(()) => break,
                Err(_) if retries < 20 => {
                    retries += 1;
                    std::thread::sleep(Duration::from_millis(250));
                }
                Err(error) if error.raw_os_error() == Some(32) => {
                    eprintln!("WebView2 profile remains locked until this process exits; remove afterward: {}", resolved.display());
                    break;
                }
                Err(error) => return Err(error.into()),
            }
        }
    }
    let outcome = result
        .lock()
        .unwrap()
        .take()
        .ok_or("smoke scenario did not finish")?;
    outcome.map_err(Into::into)
}

async fn scenario(app: tauri::AppHandle) -> Result<(), String> {
    window::show_system_monitor(app.clone()).await?;
    tokio::time::sleep(Duration::from_secs(10)).await;
    let snapshot = runtime::get_system_monitor_snapshot(app.clone())?;
    println!(
        "HARDWARE status={} devices={} populated_sensors={}",
        snapshot.collector_status,
        snapshot.hardware.len(),
        snapshot
            .hardware
            .iter()
            .flat_map(|h| &h.sensors)
            .filter(|s| s.value.is_some())
            .count()
    );
    if snapshot.collector_status != "running" || snapshot.hardware.is_empty() {
        return Err(format!(
            "Real collector did not become ready: {:?}",
            snapshot.issues
        ));
    }
    let native = app
        .get_webview_window("system-monitor")
        .ok_or("native monitor window missing")?;
    println!("NATIVE_URL {:?}", native.url());
    capture_page(&app).await?;
    println!(
        "EARLY_PAGE {:?}",
        app.state::<PageReport>().0.lock().unwrap()
    );
    if !native.is_visible().map_err(|e| e.to_string())? {
        return Err("frontend ready IPC did not show native window".into());
    }
    capture_page(&app).await?;
    let evidence = app
        .state::<PageReport>()
        .0
        .lock()
        .unwrap()
        .clone()
        .ok_or("frontend IPC report missing")?;
    println!("FRONTEND {}", serde_json::to_string(&evidence).unwrap());
    if evidence.hardware_cards == 0 || !evidence.live || evidence.error_count > 0 {
        return Err("frontend did not render live hardware data".into());
    }

    let compact = window::set_system_monitor_window(
        app.clone(),
        Some(true),
        Some(true),
        None,
        Some(window::Dock::Right),
    )
    .await?;
    tokio::time::sleep(Duration::from_secs(3)).await;
    if !compact.compact || compact.dock != window::Dock::Right {
        return Err("compact/dock state failed".into());
    }
    let monitor = native
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("monitor missing")?;
    let area = monitor.work_area();
    let position = native.outer_position().map_err(|e| e.to_string())?;
    let size = native.outer_size().map_err(|e| e.to_string())?;
    let right_gap = area.position.x + area.size.width as i32 - position.x - size.width as i32;
    println!(
        "COMPACT width={} height={} right_gap={} scale={}",
        size.width,
        size.height,
        right_gap,
        monitor.scale_factor()
    );
    if (right_gap as f64 - 8.0 * monitor.scale_factor()).abs() > 2.0 {
        return Err("native right dock is outside expected work-area margin".into());
    }
    capture_page(&app).await?;
    if !app
        .state::<PageReport>()
        .0
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|p| p.compact)
    {
        return Err("frontend compact event was not applied".into());
    }

    window::set_system_monitor_window(app.clone(), None, None, Some(true), None).await?;
    tokio::time::sleep(Duration::from_secs(2)).await;
    if !window::get_system_monitor_window_state(app.clone())?.click_through {
        return Err("click-through state did not enable".into());
    }
    window::show_system_monitor(app.clone()).await?;
    if window::get_system_monitor_window_state(app.clone())?.click_through {
        return Err("reopening did not restore mouse input".into());
    }
    println!("CLICK_THROUGH recovery=passed");

    window::hide_system_monitor(app.clone()).await?;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let stopped = runtime::get_system_monitor_snapshot(app.clone())?;
    if stopped.collector_status != "stopped" || native.is_visible().map_err(|e| e.to_string())? {
        return Err("hiding did not stop collector and hide native window".into());
    }
    let old_timestamp = stopped.sampled_at_ms;
    tokio::time::sleep(Duration::from_secs(3)).await;
    if runtime::get_system_monitor_snapshot(app.clone())?.sampled_at_ms != old_timestamp {
        return Err("hidden frontend restarted hardware collection".into());
    }
    println!("HIDDEN collector=stopped no_restart=passed");

    window::show_system_monitor(app.clone()).await?;
    tokio::time::sleep(Duration::from_secs(8)).await;
    let restarted = runtime::get_system_monitor_snapshot(app.clone())?;
    if restarted.collector_status != "running" || restarted.sampled_at_ms <= old_timestamp {
        return Err("reopening did not resume fresh samples".into());
    }
    window::set_system_monitor_window(app.clone(), Some(false), None, None, None).await?;
    tokio::time::sleep(Duration::from_secs(2)).await;
    println!("REOPEN fresh_samples=passed");
    window::hide_system_monitor(app.clone()).await?;
    Ok(())
}

async fn capture_page(app: &tauri::AppHandle) -> Result<(), String> {
    *app.state::<PageReport>().0.lock().unwrap() = None;
    app.get_webview_window("system-monitor")
        .ok_or("window missing")?
        .eval(
            r#"
      window.__TAURI__.core.invoke('smoke_page_report', { report: {
        hardware_cards: document.querySelectorAll('.sm-hardware').length,
        live: !!document.querySelector('.sm-status.is-live'),
        compact: !!document.querySelector('.sm-shell.is-compact'),
        error_count: document.querySelectorAll('.sm-error').length
      }});
    "#,
        )
        .map_err(|e| e.to_string())?;
    tokio::time::sleep(Duration::from_millis(600)).await;
    Ok(())
}
