pub mod fps;
pub mod runtime;
pub mod types;
pub mod window;

pub fn init(app: &tauri::AppHandle) {
    runtime::init(app);
    window::init(app);
}

pub fn shutdown(app: &tauri::AppHandle) {
    runtime::shutdown(app);
}
