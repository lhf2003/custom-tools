use notify::event::{ModifyKind, RenameMode};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::PathBuf;
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

use crate::db::DatabaseState;
use crate::search::IndexStore;

/// Debounce interval for file system events
const DEBOUNCE_MS: u64 = 500;

/// Message type for watcher events
#[derive(Debug, Clone)]
pub enum WatcherEvent {
    /// File created or modified
    Add(PathBuf),
    /// File removed
    Remove(PathBuf),
    /// Directory removed (all shortcuts under it are stale)
    RemoveDir(PathBuf),
}

/// File system watcher for Start Menu and Desktop directories
pub struct AppWatcher {
    watcher: RecommendedWatcher,
    db_state: Arc<DatabaseState>,
}

impl AppWatcher {
    /// Start watching application directories
    pub fn start(index: Arc<IndexStore>, db_state: Arc<DatabaseState>) -> anyhow::Result<Self> {
        let (tx, rx) = mpsc::channel::<WatcherEvent>();

        // Create watcher with debounced handler
        let watcher =
            notify::recommended_watcher(move |res: Result<Event, notify::Error>| match res {
                Ok(event) => {
                    for (i, path) in event.paths.into_iter().enumerate() {
                        let removing = match event.kind {
                            EventKind::Remove(_)
                            | EventKind::Modify(ModifyKind::Name(RenameMode::From)) => true,
                            EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => i == 0,
                            EventKind::Create(_) | EventKind::Modify(_) => false,
                            _ => continue,
                        };
                        let change = match (removing, is_lnk_file(&path)) {
                            (true, true) => WatcherEvent::Remove(path),
                            (false, true) => WatcherEvent::Add(path),
                            (true, false) if path.extension().is_none() => {
                                WatcherEvent::RemoveDir(path)
                            }
                            _ => continue,
                        };
                        let _ = tx.send(change);
                    }
                }
                Err(e) => {
                    log::warn!("File watcher error: {}", e);
                }
            })?;

        let mut app_watcher = Self { watcher, db_state };

        // Watch directories
        app_watcher.watch_directories()?;

        // Start background processor in a separate thread
        thread::spawn(move || {
            process_events(index, rx);
        });

        Ok(app_watcher)
    }

    fn watch_directories(&mut self) -> anyhow::Result<()> {
        // System start menu
        let system_start_menu =
            PathBuf::from("C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs");
        if system_start_menu.exists() {
            self.watcher
                .watch(&system_start_menu, RecursiveMode::Recursive)?;
            log::info!(
                "Watching system start menu: {}",
                system_start_menu.display()
            );
        }

        // User start menu
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            let user_start_menu = PathBuf::from(user_profile)
                .join("AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs");
            if user_start_menu.exists() {
                self.watcher
                    .watch(&user_start_menu, RecursiveMode::Recursive)?;
                log::info!("Watching user start menu: {}", user_start_menu.display());
            }
        }

        // Desktop
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            let desktop = PathBuf::from(user_profile).join("Desktop");
            if desktop.exists() {
                self.watcher.watch(&desktop, RecursiveMode::Recursive)?;
                log::info!("Watching desktop: {}", desktop.display());
            }
        }

        // 自定义扫描目录（数据库 custom_scan_dirs）：没有 watcher 覆盖时，
        // 其中的应用增删只能等 24h 全量扫描——必须纳入监听
        for dir_path in super::load_custom_dirs(&Some(self.db_state.clone())) {
            let dir = PathBuf::from(dir_path);
            if dir.as_os_str().to_string_lossy().starts_with("\\\\") {
                log::warn!("Skipping UNC watch directory: {}", dir.display());
                continue;
            }
            if !dir.exists() {
                continue;
            }
            match self.watcher.watch(&dir, RecursiveMode::Recursive) {
                Ok(()) => log::info!("Watching custom dir: {}", dir.display()),
                Err(e) => log::warn!("Failed to watch custom dir {}: {}", dir.display(), e),
            }
        }

        Ok(())
    }
}

/// 从第一条变更开始限时收集。持续变更不会推迟发布，单条变更也不要求下一次事件唤醒。
fn process_events(index: Arc<IndexStore>, receiver: mpsc::Receiver<WatcherEvent>) {
    while let Ok(first) = receiver.recv() {
        let deadline = Instant::now() + Duration::from_millis(DEBOUNCE_MS);
        let mut batch = vec![first];
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            let Ok(event) = receiver.recv_timeout(left) else {
                break;
            };
            batch.push(event);
        }
        if let Err(error) = index.update(|idx| {
            for event in batch {
                let result = match event {
                    WatcherEvent::Add(path) => idx.add_or_update_app(&path),
                    WatcherEvent::Remove(path) => idx.remove_app(&path),
                    WatcherEvent::RemoveDir(dir) => idx.remove_app_by_prefix(&dir),
                };
                if let Err(error) = result {
                    log::warn!("Failed to process app change: {error}");
                }
            }
            Ok(())
        }) {
            log::error!("Failed to publish app changes: {error}");
        }
    }
}

fn is_lnk_file(path: &std::path::Path) -> bool {
    path.extension()
        .map(|ext| ext.eq_ignore_ascii_case("lnk"))
        .unwrap_or(false)
}

/// Initialize file watcher on app startup
pub fn init_watcher(
    index: Arc<IndexStore>,
    db_state: Arc<DatabaseState>,
) -> anyhow::Result<AppWatcher> {
    AppWatcher::start(index, db_state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::{AppItem, SearchIndex};

    #[test]
    fn pending_removals_are_applied_together_even_when_the_watcher_closes() {
        let mut index = SearchIndex::new();
        index.apps = Arc::new(
            [r"C:\Foo\A.lnk", r"C:\Foo2\B.lnk", r"C:\C.lnk"]
                .map(|path| AppItem {
                    path: path.into(),
                    name: path.into(),
                    icon: None,
                    pinyin_initials: String::new(),
                })
                .to_vec(),
        );
        let index = Arc::new(IndexStore::new(index));
        let old = index.snapshot();
        let (tx, rx) = mpsc::channel();
        tx.send(WatcherEvent::RemoveDir(r"C:\foo".into())).unwrap();
        tx.send(WatcherEvent::Remove(r"C:\c.lnk".into())).unwrap();
        drop(tx);
        process_events(index.clone(), rx);
        assert_eq!(old.apps().len(), 3);
        assert_eq!(index.snapshot().apps().len(), 1);
        assert_eq!(index.snapshot().apps()[0].path, r"C:\Foo2\B.lnk");
    }
}
