//! 工作台持久数据。文件是引用，文本和剪贴板图片由工作台独立保存。
//! 专注以 UTC 截止时间为真源；窗口关闭、休眠或刷新不会延长计时。

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

use crate::db::DatabaseState;

const DEFAULT_FOCUS_SECONDS: i64 = 25 * 60;
const MAX_FOCUS_SECONDS: i64 = 24 * 60 * 60;
const MAX_TEXT_BYTES: usize = 1_000_000;
const MAX_FILES_PER_ADD: usize = 100;
const IMAGE_DIRECTORY: &str = "workbench-images";
const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct WorkbenchItem {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub text: Option<String>,
    pub path: Option<String>,
    pub is_pinned: bool,
    pub is_missing: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkbenchQuickNote {
    pub content: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkbenchFocus {
    pub status: String,
    pub duration_seconds: i64,
    pub deadline_at: Option<i64>,
    pub remaining_seconds: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct WorkbenchResidentSummary {
    pub label: String,
    pub item_count: usize,
    pub focus_active: bool,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkbenchFocusAction {
    Start,
    Pause,
    Resume,
    Reset,
}

pub fn init_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS workbench_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL CHECK (kind IN ('file', 'text', 'image')),
            title TEXT NOT NULL,
            text TEXT,
            path TEXT,
            is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            CHECK ((kind = 'text' AND text IS NOT NULL AND path IS NULL)
                OR (kind IN ('file', 'image') AND path IS NOT NULL AND text IS NULL))
        );
        CREATE INDEX IF NOT EXISTS idx_workbench_items_order
            ON workbench_items(is_pinned DESC, created_at DESC, id DESC);
        CREATE TABLE IF NOT EXISTS workbench_note (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            content TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL DEFAULT 0
        );
        INSERT OR IGNORE INTO workbench_note(id) VALUES (1);
        CREATE TABLE IF NOT EXISTS workbench_focus (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            status TEXT NOT NULL DEFAULT 'idle'
                CHECK (status IN ('idle', 'running', 'paused', 'completed')),
            duration_seconds INTEGER NOT NULL DEFAULT 1500
                CHECK (duration_seconds BETWEEN 1 AND 86400),
            deadline_at INTEGER,
            remaining_seconds INTEGER NOT NULL DEFAULT 1500
                CHECK (remaining_seconds >= 0 AND remaining_seconds <= duration_seconds),
            updated_at INTEGER NOT NULL DEFAULT 0,
            CHECK ((status = 'running' AND deadline_at IS NOT NULL)
                OR (status != 'running' AND deadline_at IS NULL))
        );
        INSERT OR IGNORE INTO workbench_focus(id) VALUES (1);",
    )
}

fn open_connection(db: &DatabaseState) -> Result<Connection, String> {
    let conn = Connection::open(&db.0).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    Ok(conn)
}

fn data_directory(db: &DatabaseState) -> Result<&Path, String> {
    db.0.parent()
        .ok_or_else(|| "工作台数据目录不可用".to_string())
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

// 单实例内，条目与专注的写操作均由 mutate 提交。便签不影响任务栏。
static SUMMARY_REVISION: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
pub(crate) struct ResidentSummaryCache {
    snapshot: Option<(u64, usize, WorkbenchFocus)>,
}

impl ResidentSummaryCache {
    pub(crate) fn read(&mut self, db_path: &Path) -> Result<WorkbenchResidentSummary, String> {
        self.read_at(SUMMARY_REVISION.load(Ordering::Acquire), now(), || {
            let conn = open_connection(&DatabaseState(db_path.to_path_buf()))?;
            conn.busy_timeout(Duration::from_millis(150))
                .map_err(|e| e.to_string())?;
            Ok(conn)
        })
    }

    // 每次按截止时间计算显示值；仅首次或成功提交条目、专注时重读数据库。
    fn read_at(
        &mut self,
        revision: u64,
        timestamp: i64,
        open: impl FnOnce() -> Result<Connection, String>,
    ) -> Result<WorkbenchResidentSummary, String> {
        if let Some((cached, count, focus)) = &self.snapshot {
            if *cached == revision {
                return Ok(format_resident_summary(*count, focus, timestamp));
            }
        }
        let (count, focus) = load_resident_state(&open()?, timestamp)?;
        let summary = format_resident_summary(count, &focus, timestamp);
        self.snapshot = Some((revision, count, focus));
        Ok(summary)
    }
}

fn load_resident_state(
    conn: &Connection,
    timestamp: i64,
) -> Result<(usize, WorkbenchFocus), String> {
    let item_count = conn
        .query_row("SELECT count(*) FROM workbench_items", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    Ok((item_count, load_focus(conn, timestamp)?))
}

#[cfg(test)]
fn read_resident_summary(
    conn: &Connection,
    timestamp: i64,
) -> Result<WorkbenchResidentSummary, String> {
    let (count, focus) = load_resident_state(conn, timestamp)?;
    Ok(format_resident_summary(count, &focus, timestamp))
}

fn format_resident_summary(
    item_count: usize,
    focus: &WorkbenchFocus,
    timestamp: i64,
) -> WorkbenchResidentSummary {
    let remaining = if focus.status == "running" {
        focus
            .deadline_at
            .map(|deadline| deadline.saturating_sub(timestamp))
            .unwrap_or(0)
    } else {
        focus.remaining_seconds
    }
    .clamp(0, focus.duration_seconds);
    let focus_active = focus.status == "running" && remaining > 0;
    let label = match focus.status.as_str() {
        "running" if focus_active => {
            format!("专注 {:02}:{:02}", remaining / 60, remaining % 60)
        }
        "paused" => format!("暂停 {:02}:{:02}", remaining / 60, remaining % 60),
        "running" | "completed" => "专注已完成".to_string(),
        _ => "随手工作台".to_string(),
    };
    WorkbenchResidentSummary {
        label,
        item_count,
        focus_active,
    }
}

async fn offload<T, F>(db_path: PathBuf, operation: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(DatabaseState) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || operation(DatabaseState(db_path)))
        .await
        .map_err(|e| format!("工作台后台任务失败: {}", e))?
}

fn load_focus(conn: &Connection, now: i64) -> Result<WorkbenchFocus, String> {
    // 只读投影。到期时即使所有窗口都已关闭，重开后也按原截止时间展示完成。
    let mut focus = conn
        .query_row(
            "SELECT status, duration_seconds, deadline_at, remaining_seconds, updated_at
             FROM workbench_focus WHERE id = 1",
            [],
            |row| {
                Ok(WorkbenchFocus {
                    status: row.get(0)?,
                    duration_seconds: row.get(1)?,
                    deadline_at: row.get(2)?,
                    remaining_seconds: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            },
        )
        .map_err(|e| e.to_string())?;
    if let Some(deadline) = focus.deadline_at {
        focus.remaining_seconds = deadline
            .saturating_sub(now)
            .clamp(0, focus.duration_seconds);
        if deadline <= now {
            focus.status = "completed".into();
            focus.deadline_at = None;
            focus.updated_at = deadline;
        }
    }
    Ok(focus)
}

fn load_items(conn: &Connection) -> Result<Vec<WorkbenchItem>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, title, text, path, is_pinned, created_at, updated_at
             FROM workbench_items ORDER BY is_pinned DESC, created_at DESC, id DESC",
        )
        .map_err(|e| e.to_string())?;
    let items = stmt
        .query_map([], |row| {
            let path: Option<String> = row.get(4)?;
            Ok(WorkbenchItem {
                id: row.get(0)?,
                kind: row.get(1)?,
                title: row.get(2)?,
                text: row.get(3)?,
                path,
                is_pinned: row.get(5)?,
                is_missing: false,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(items)
}

fn load_note(conn: &Connection) -> Result<WorkbenchQuickNote, String> {
    conn.query_row(
        "SELECT content, updated_at FROM workbench_note WHERE id = 1",
        [],
        |row| {
            Ok(WorkbenchQuickNote {
                content: row.get(0)?,
                updated_at: row.get(1)?,
            })
        },
    )
    .map_err(|e| e.to_string())
}

fn resolve_file_status(items: &mut [WorkbenchItem]) {
    for item in items {
        item.is_missing = item
            .path
            .as_ref()
            .is_some_and(|path| !Path::new(path).exists());
    }
}

const ITEMS_CHANGED: &str = "workbench:items-changed";
const FOCUS_CHANGED: &str = "workbench:focus-changed";

fn mutate(
    db: &DatabaseState,
    app: &AppHandle,
    event: &str,
    mutation: impl FnOnce(&Connection, i64) -> Result<(), String>,
) -> Result<(), String> {
    let mut conn = open_connection(db)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    mutation(&tx, now())?;
    tx.commit().map_err(|e| e.to_string())?;
    SUMMARY_REVISION.fetch_add(1, Ordering::Release);
    if let Err(error) = app.emit(event, ()) {
        log::warn!("工作台数据已保存，但窗口刷新通知失败: {error}");
    }
    Ok(())
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn validate_file_reference(path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err("请选择文件或文件夹的完整路径".to_string());
    }
    let metadata = std::fs::metadata(&path).map_err(|e| format!("无法访问文件: {}", e))?;
    if !metadata.is_file() && !metadata.is_dir() {
        return Err("中转站只接收文件或文件夹引用".to_string());
    }
    Ok(path)
}

fn validate_paths(paths: &[String]) -> Result<Vec<PathBuf>, String> {
    if paths.is_empty() || paths.len() > MAX_FILES_PER_ADD {
        return Err(format!("一次请选择 1–{} 个文件或文件夹", MAX_FILES_PER_ADD));
    }
    paths
        .iter()
        .map(|path| validate_file_reference(path))
        .collect()
}

fn clipboard_file_references(content: &str) -> Result<Vec<PathBuf>, String> {
    let paths: Vec<String> = content
        .lines()
        .filter(|path| !path.is_empty())
        .map(str::to_owned)
        .collect();
    validate_paths(&paths)
}

fn insert_files(conn: &Connection, paths: &[PathBuf], now: i64) -> Result<(), String> {
    for path in paths {
        conn.execute(
            "INSERT INTO workbench_items(kind, title, path, created_at, updated_at)
             VALUES ('file', ?1, ?2, ?3, ?3)",
            params![file_name(path), path.to_string_lossy(), now],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn validate_text(text: &str, allow_empty: bool) -> Result<(), String> {
    if !allow_empty && text.trim().is_empty() {
        return Err("内容不能为空".to_string());
    }
    if text.len() > MAX_TEXT_BYTES {
        return Err("文字内容超过 1 MB，请保存为文件后添加引用".to_string());
    }
    Ok(())
}

fn insert_text(conn: &Connection, text: &str, now: i64) -> Result<(), String> {
    validate_text(text, false)?;
    let title: String = text
        .trim()
        .lines()
        .next()
        .unwrap_or_default()
        .chars()
        .take(80)
        .collect();
    conn.execute(
        "INSERT INTO workbench_items(kind, title, text, created_at, updated_at)
         VALUES ('text', ?1, ?2, ?3, ?3)",
        params![title, text, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn copy_owned_image(source: &Path, directory: &Path) -> Result<PathBuf, String> {
    let metadata = std::fs::metadata(source).map_err(|e| format!("读取剪贴板图片失败: {}", e))?;
    if !metadata.is_file() || metadata.len() > MAX_IMAGE_BYTES {
        return Err("剪贴板图片不可用或超过 64 MB".to_string());
    }
    std::fs::create_dir_all(directory).map_err(|e| format!("创建图片目录失败: {}", e))?;
    let destination = directory.join(format!("{:032x}.png", rand::random::<u128>()));
    if let Err(error) = std::fs::copy(source, &destination) {
        remove_owned_image(&destination, directory);
        return Err(format!("保存工作台图片失败: {}", error));
    }
    Ok(destination)
}

fn remove_owned_image(path: &Path, directory: &Path) {
    // 删除只允许工作台生成的单层图片路径，永不跟随条目去删除外部文件。
    let valid_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .and_then(|name| name.strip_suffix(".png"))
        .is_some_and(|stem| stem.len() == 32 && stem.chars().all(|c| c.is_ascii_hexdigit()));
    if path.parent() != Some(directory) || !valid_name {
        log::warn!("拒绝清理不属于工作台的图片路径");
        return;
    }
    if let Err(error) = std::fs::remove_file(path) {
        if error.kind() != std::io::ErrorKind::NotFound {
            log::warn!("工作台条目已删除，但其图片文件清理失败: {}", error);
        }
    }
}

fn delete_item(conn: &Connection, id: i64) -> Result<Option<String>, String> {
    let item: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT kind, path FROM workbench_items WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (kind, path) = item.ok_or("条目已不存在")?;
    conn.execute("DELETE FROM workbench_items WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    // 文件引用的 path 绝不进入清理管线。
    Ok(if kind == "image" { path } else { None })
}

fn apply_focus_action(
    conn: &Connection,
    action: WorkbenchFocusAction,
    duration_seconds: Option<i64>,
    now: i64,
) -> Result<(), String> {
    let focus = load_focus(conn, now)?;
    let (status, duration, deadline, remaining) = match action {
        WorkbenchFocusAction::Start | WorkbenchFocusAction::Reset => {
            let duration = duration_seconds.unwrap_or(DEFAULT_FOCUS_SECONDS);
            if !(1..=MAX_FOCUS_SECONDS).contains(&duration) {
                return Err("专注时长应在 1 秒至 24 小时之间".to_string());
            }
            if matches!(action, WorkbenchFocusAction::Start) {
                ("running", duration, Some(now + duration), duration)
            } else {
                ("idle", duration, None, duration)
            }
        }
        WorkbenchFocusAction::Pause => {
            if focus.status != "running" {
                return Err("当前没有正在进行的专注".to_string());
            }
            (
                "paused",
                focus.duration_seconds,
                None,
                focus.remaining_seconds,
            )
        }
        WorkbenchFocusAction::Resume => {
            if focus.status != "paused" {
                return Err("只有已暂停的专注可以继续".to_string());
            }
            (
                "running",
                focus.duration_seconds,
                Some(now + focus.remaining_seconds),
                focus.remaining_seconds,
            )
        }
    };
    conn.execute(
        "UPDATE workbench_focus SET status = ?1, duration_seconds = ?2, deadline_at = ?3,
            remaining_seconds = ?4, updated_at = ?5 WHERE id = 1",
        params![status, duration, deadline, remaining, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_workbench_items(
    db_state: State<'_, DatabaseState>,
) -> Result<Vec<WorkbenchItem>, String> {
    offload(db_state.0.clone(), |db| {
        let mut items = load_items(&open_connection(&db)?)?;
        resolve_file_status(&mut items);
        Ok(items)
    })
    .await
}

#[tauri::command]
pub async fn get_workbench_focus(
    db_state: State<'_, DatabaseState>,
) -> Result<WorkbenchFocus, String> {
    offload(db_state.0.clone(), |db| {
        load_focus(&open_connection(&db)?, now())
    })
    .await
}

#[tauri::command]
pub async fn get_workbench_note(
    db_state: State<'_, DatabaseState>,
) -> Result<WorkbenchQuickNote, String> {
    offload(db_state.0.clone(), |db| load_note(&open_connection(&db)?)).await
}

#[tauri::command]
pub async fn workbench_add_files(
    db_state: State<'_, DatabaseState>,
    app_handle: AppHandle,
    paths: Vec<String>,
) -> Result<(), String> {
    offload(db_state.0.clone(), move |db| {
        let paths = validate_paths(&paths)?;
        mutate(&db, &app_handle, ITEMS_CHANGED, |conn, now| {
            insert_files(conn, &paths, now)
        })
    })
    .await
}

#[tauri::command]
pub async fn workbench_add_text(
    db_state: State<'_, DatabaseState>,
    app_handle: AppHandle,
    text: String,
) -> Result<(), String> {
    offload(db_state.0.clone(), move |db| {
        mutate(&db, &app_handle, ITEMS_CHANGED, |conn, now| {
            insert_text(conn, &text, now)
        })
    })
    .await
}

#[tauri::command]
pub async fn workbench_collect_clipboard(
    db_state: State<'_, DatabaseState>,
    app_handle: AppHandle,
    id: i64,
) -> Result<(), String> {
    offload(db_state.0.clone(), move |db| {
        let directory = data_directory(&db)?.join(IMAGE_DIRECTORY);
        let conn = open_connection(&db)?;
        let (kind, content): (String, String) = conn
            .query_row(
                "SELECT content_type, content FROM clipboard_history WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or("这条剪贴板记录已不存在")?;
        drop(conn);
        // 校验文件和复制图片均在写事务外执行，避免长时间占用其他模块的数据库。
        let paths = if kind == "file" {
            clipboard_file_references(&content)?
        } else {
            Vec::new()
        };
        let copied_image = if kind == "image" {
            Some(copy_owned_image(Path::new(&content), &directory)?)
        } else {
            None
        };
        let result = mutate(&db, &app_handle, ITEMS_CHANGED, |conn, now| {
            match kind.as_str() {
                "text" => insert_text(conn, &content, now),
                "file" => insert_files(conn, &paths, now),
                "image" => {
                    let destination = copied_image.as_ref().ok_or("工作台图片保存失败")?;
                    conn.execute(
                        "INSERT INTO workbench_items(kind, title, path, created_at, updated_at)
                     VALUES ('image', '粘贴的图片', ?1, ?2, ?2)",
                        params![destination.to_string_lossy(), now],
                    )
                    .map_err(|e| e.to_string())?;
                    Ok(())
                }
                _ => Err("不支持的剪贴板内容类型".to_string()),
            }
        });
        if result.is_err() {
            if let Some(path) = copied_image {
                remove_owned_image(&path, &directory);
            }
        }
        result
    })
    .await
}

#[tauri::command]
pub async fn workbench_remove_item(
    db_state: State<'_, DatabaseState>,
    app_handle: AppHandle,
    id: i64,
) -> Result<(), String> {
    offload(db_state.0.clone(), move |db| {
        let directory = data_directory(&db)?.join(IMAGE_DIRECTORY);
        let mut image_to_remove = None;
        let result = mutate(&db, &app_handle, ITEMS_CHANGED, |conn, _| {
            image_to_remove = delete_item(conn, id)?;
            Ok(())
        });
        if result.is_ok() {
            if let Some(path) = image_to_remove {
                remove_owned_image(Path::new(&path), &directory);
            }
        }
        result
    })
    .await
}

#[tauri::command]
pub async fn workbench_set_item_pinned(
    db_state: State<'_, DatabaseState>,
    app_handle: AppHandle,
    id: i64,
    pinned: bool,
) -> Result<(), String> {
    offload(db_state.0.clone(), move |db| {
        mutate(&db, &app_handle, ITEMS_CHANGED, |conn, now| {
            let count = conn
                .execute(
                    "UPDATE workbench_items SET is_pinned = ?1, updated_at = ?2 WHERE id = ?3",
                    params![pinned, now, id],
                )
                .map_err(|e| e.to_string())?;
            if count == 0 {
                return Err("条目已不存在".to_string());
            }
            Ok(())
        })
    })
    .await
}

#[tauri::command]
pub async fn workbench_relocate_file(
    db_state: State<'_, DatabaseState>,
    app_handle: AppHandle,
    id: i64,
    path: String,
) -> Result<(), String> {
    offload(db_state.0.clone(), move |db| {
        let path = validate_file_reference(&path)?;
        mutate(&db, &app_handle, ITEMS_CHANGED, |conn, now| {
            let count = conn
                .execute(
                    "UPDATE workbench_items SET title = ?1, path = ?2, updated_at = ?3
             WHERE id = ?4 AND kind = 'file'",
                    params![file_name(&path), path.to_string_lossy(), now, id],
                )
                .map_err(|e| e.to_string())?;
            if count == 0 {
                return Err("文件引用已不存在，或此条目不是文件引用".to_string());
            }
            Ok(())
        })
    })
    .await
}

// 随手记只有工作台一个读写方，直接返回已提交的内容，不广播全局失效事件。
fn save_note(
    conn: &Connection,
    content: String,
    updated_at: i64,
) -> Result<WorkbenchQuickNote, String> {
    validate_text(&content, true)?;
    let count = conn
        .execute(
            "UPDATE workbench_note SET content = ?1, updated_at = ?2 WHERE id = 1",
            params![content, updated_at],
        )
        .map_err(|e| e.to_string())?;
    if count != 1 {
        return Err("工作台便签不存在".into());
    }
    Ok(WorkbenchQuickNote {
        content,
        updated_at,
    })
}

#[tauri::command]
pub async fn workbench_save_note(
    db_state: State<'_, DatabaseState>,
    content: String,
) -> Result<WorkbenchQuickNote, String> {
    offload(db_state.0.clone(), move |db| {
        save_note(&open_connection(&db)?, content, now())
    })
    .await
}

#[tauri::command]
pub async fn workbench_focus_action(
    db_state: State<'_, DatabaseState>,
    app_handle: AppHandle,
    action: WorkbenchFocusAction,
    duration_seconds: Option<i64>,
) -> Result<(), String> {
    offload(db_state.0.clone(), move |db| {
        mutate(&db, &app_handle, FOCUS_CHANGED, |conn, now| {
            apply_focus_action(conn, action, duration_seconds, now)
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        conn
    }

    fn temporary_directory() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "flowhub-workbench-test-{:032x}",
            rand::random::<u128>()
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn initial_state_contains_no_sample_content() {
        let conn = database();
        assert!(load_items(&conn).unwrap().is_empty());
        assert_eq!(load_note(&conn).unwrap().content, "");
        let focus = load_focus(&conn, 100).unwrap();
        assert_eq!(focus.status, "idle");
        assert_eq!(focus.remaining_seconds, 1500);
        assert_eq!(focus.deadline_at, None);
    }

    #[test]
    fn focus_projection_works_read_only_without_items_or_note() {
        let conn = database();
        apply_focus_action(&conn, WorkbenchFocusAction::Start, Some(30), 100).unwrap();
        conn.execute_batch(
            "DROP TABLE workbench_items; DROP TABLE workbench_note; PRAGMA query_only=ON;",
        )
        .unwrap();
        assert_eq!(load_focus(&conn, 105).unwrap().remaining_seconds, 25);
        let expired = load_focus(&conn, 160).unwrap();
        assert_eq!(expired.status, "completed");
        assert_eq!(expired.updated_at, 130);
        assert_eq!(expired.deadline_at, None);
    }

    #[test]
    fn autosave_is_independent_of_items_and_focus() {
        let conn = database();
        conn.execute_batch("DROP TABLE workbench_items; DROP TABLE workbench_focus;")
            .unwrap();
        let saved = save_note(&conn, "最新内容".into(), 42).unwrap();
        assert_eq!(saved.content, load_note(&conn).unwrap().content);
        assert_eq!(saved.updated_at, 42);
        assert!(save_note(&conn, "x".repeat(MAX_TEXT_BYTES + 1), 43).is_err());
        assert_eq!(load_note(&conn).unwrap().content, "最新内容");
    }

    #[test]
    fn resident_ticks_without_reopening_db_and_retries_a_failed_invalidation() {
        let conn = database();
        apply_focus_action(&conn, WorkbenchFocusAction::Start, Some(30), 100).unwrap();
        let mut cache = ResidentSummaryCache::default();
        assert_eq!(
            cache.read_at(0, 101, || Ok(conn)).unwrap().label,
            "专注 00:29"
        );
        assert_eq!(
            cache.read_at(0, 110, || panic!()).unwrap().label,
            "专注 00:20"
        );
        assert_eq!(
            cache.read_at(0, 131, || panic!()).unwrap().label,
            "专注已完成"
        );
        assert!(cache.read_at(1, 132, || Err("busy".into())).is_err());
        let updated = database();
        insert_text(&updated, "新条目", 133).unwrap();
        assert_eq!(cache.read_at(1, 133, || Ok(updated)).unwrap().item_count, 1);
    }

    #[test]
    fn resident_summary_initial_state_needs_no_note_content() {
        let conn = database();
        conn.execute("DROP TABLE workbench_note", []).unwrap();
        conn.pragma_update(None, "query_only", true).unwrap();
        assert_eq!(
            read_resident_summary(&conn, 100).unwrap(),
            WorkbenchResidentSummary {
                label: "随手工作台".into(),
                item_count: 0,
                focus_active: false,
            }
        );
    }

    #[test]
    fn resident_summary_restores_deadline_after_restart() {
        let directory = temporary_directory();
        let path = directory.join("workbench.db");
        let conn = Connection::open(&path).unwrap();
        init_schema(&conn).unwrap();
        insert_text(&conn, "稍后处理", 100).unwrap();
        apply_focus_action(&conn, WorkbenchFocusAction::Start, Some(1500), 100).unwrap();
        drop(conn);

        let reopened = Connection::open(&path).unwrap();
        reopened.pragma_update(None, "query_only", true).unwrap();
        assert_eq!(
            read_resident_summary(&reopened, 101).unwrap(),
            WorkbenchResidentSummary {
                label: "专注 24:59".into(),
                item_count: 1,
                focus_active: true,
            }
        );
        assert_eq!(
            read_resident_summary(&reopened, 900).unwrap().label,
            "专注 11:40"
        );
        drop(reopened);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn resident_summary_paused_time_does_not_decrease() {
        let conn = database();
        apply_focus_action(&conn, WorkbenchFocusAction::Start, Some(1500), 100).unwrap();
        apply_focus_action(&conn, WorkbenchFocusAction::Pause, None, 101).unwrap();
        conn.pragma_update(None, "query_only", true).unwrap();
        let summary = read_resident_summary(&conn, 102).unwrap();
        assert_eq!(summary.label, "暂停 24:59");
        assert!(!summary.focus_active);
        assert_eq!(summary, read_resident_summary(&conn, 10_000).unwrap());
    }

    #[test]
    fn resident_summary_displays_expiry_without_updating_focus() {
        let conn = database();
        apply_focus_action(&conn, WorkbenchFocusAction::Start, Some(1500), 100).unwrap();
        conn.pragma_update(None, "query_only", true).unwrap();
        let summary = read_resident_summary(&conn, 1600).unwrap();
        assert_eq!(summary.label, "专注已完成");
        assert!(!summary.focus_active);
        let stored: (String, Option<i64>, i64) = conn
            .query_row(
                "SELECT status, deadline_at, remaining_seconds FROM workbench_focus WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(stored, ("running".into(), Some(1600), 1500));
        let completed = WorkbenchFocus {
            status: "completed".into(),
            duration_seconds: 1500,
            deadline_at: None,
            remaining_seconds: 0,
            updated_at: 1600,
        };
        assert_eq!(summary, format_resident_summary(0, &completed, 1700));
    }

    #[test]
    fn focus_uses_deadline_across_long_absence_and_pause() {
        let conn = database();
        apply_focus_action(&conn, WorkbenchFocusAction::Start, Some(1500), 100).unwrap();
        assert_eq!(load_focus(&conn, 200).unwrap().remaining_seconds, 1400);
        apply_focus_action(&conn, WorkbenchFocusAction::Pause, None, 250).unwrap();
        let paused = load_focus(&conn, 10_000).unwrap();
        assert_eq!(paused.remaining_seconds, 1350);
        assert_eq!(paused.deadline_at, None);
        apply_focus_action(&conn, WorkbenchFocusAction::Resume, None, 10_000).unwrap();
        assert_eq!(load_focus(&conn, 10_001).unwrap().deadline_at, Some(11_350));
        let completed = load_focus(&conn, 12_000).unwrap();
        assert_eq!(completed.status, "completed");
        assert_eq!(completed.remaining_seconds, 0);
        assert_eq!(completed.updated_at, 11_350);
        assert!(apply_focus_action(&conn, WorkbenchFocusAction::Resume, None, 12_000).is_err());
    }

    #[test]
    fn focus_rejects_invalid_durations_without_overwriting_timer() {
        let conn = database();
        apply_focus_action(&conn, WorkbenchFocusAction::Start, Some(60), 10).unwrap();
        assert!(apply_focus_action(&conn, WorkbenchFocusAction::Start, Some(0), 10).is_err());
        assert!(apply_focus_action(&conn, WorkbenchFocusAction::Start, Some(86_401), 10).is_err());
        assert_eq!(load_focus(&conn, 10).unwrap().deadline_at, Some(70));
    }

    #[test]
    fn reference_removal_keeps_source_and_missing_state_is_live() {
        let directory = temporary_directory();
        let source = directory.join("reference.txt");
        std::fs::write(&source, "user content").unwrap();
        let conn = database();
        insert_files(&conn, &[source.clone()], 100).unwrap();
        let mut data = load_items(&conn).unwrap();
        resolve_file_status(&mut data);
        assert!(!data[0].is_missing);
        assert_eq!(delete_item(&conn, data[0].id).unwrap(), None);
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "user content");
        insert_files(&conn, &[source.clone()], 100).unwrap();
        std::fs::remove_file(&source).unwrap();
        let mut data = load_items(&conn).unwrap();
        resolve_file_status(&mut data);
        assert!(data[0].is_missing);
        std::fs::remove_dir(&directory).unwrap();
    }

    #[test]
    fn owned_image_copy_survives_source_cleanup_and_only_own_file_is_removed() {
        let directory = temporary_directory();
        let owned_directory = directory.join(IMAGE_DIRECTORY);
        let source = directory.join("clipboard.png");
        std::fs::write(&source, b"image bytes").unwrap();
        let owned = copy_owned_image(&source, &owned_directory).unwrap();
        remove_owned_image(&source, &owned_directory);
        assert!(source.exists());
        std::fs::remove_file(&source).unwrap();
        assert_eq!(std::fs::read(&owned).unwrap(), b"image bytes");
        remove_owned_image(&owned, &owned_directory);
        assert!(!owned.exists());
        std::fs::remove_dir(&owned_directory).unwrap();
        std::fs::remove_dir(&directory).unwrap();
    }

    #[test]
    fn text_preserves_whitespace_and_unicode_and_rejects_empty() {
        let conn = database();
        let text = "  第一行 📝\n第二行\n";
        insert_text(&conn, text, 100).unwrap();
        let items = load_items(&conn).unwrap();
        assert_eq!(items[0].text.as_deref(), Some(text));
        assert_eq!(items[0].title, "第一行 📝");
        assert!(insert_text(&conn, "  \n ", 100).is_err());
    }

    #[test]
    fn invalid_file_batch_is_rejected_before_insert() {
        let directory = temporary_directory();
        let source = directory.join("valid.txt");
        std::fs::write(&source, "keep").unwrap();
        let paths = vec![
            source.to_string_lossy().into_owned(),
            directory.join("missing.txt").to_string_lossy().into_owned(),
        ];
        assert!(validate_paths(&paths).is_err());
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "keep");
        std::fs::remove_file(&source).unwrap();
        std::fs::remove_dir(&directory).unwrap();
    }

    #[test]
    fn clipboard_file_list_preserves_each_reference() {
        let directory = temporary_directory();
        let first = directory.join("file with spaces.txt");
        let second = directory.join("第二个文件.txt");
        std::fs::write(&first, "one").unwrap();
        std::fs::write(&second, "two").unwrap();
        let paths =
            clipboard_file_references(&format!("{}\r\n{}\r\n", first.display(), second.display()))
                .unwrap();
        assert_eq!(paths, vec![first.clone(), second.clone()]);
        let conn = database();
        insert_files(&conn, &paths, 10).unwrap();
        assert_eq!(load_items(&conn).unwrap().len(), 2);
        std::fs::remove_file(first).unwrap();
        std::fs::remove_file(second).unwrap();
        std::fs::remove_dir(&directory).unwrap();
    }

    #[test]
    fn oversized_image_is_rejected_before_copy() {
        let directory = temporary_directory();
        let source = directory.join("oversized.png");
        let file = std::fs::File::create(&source).unwrap();
        file.set_len(MAX_IMAGE_BYTES + 1).unwrap();
        drop(file);
        let images = directory.join(IMAGE_DIRECTORY);
        assert!(copy_owned_image(&source, &images).is_err());
        assert!(!images.exists());
        assert!(source.exists());
        std::fs::remove_file(source).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn deadline_is_restored_from_database_after_restart() {
        let directory = temporary_directory();
        let path = directory.join("workbench.db");
        let conn = Connection::open(&path).unwrap();
        init_schema(&conn).unwrap();
        apply_focus_action(&conn, WorkbenchFocusAction::Start, Some(1500), 100).unwrap();
        drop(conn);
        let reopened = Connection::open(&path).unwrap();
        assert_eq!(load_focus(&reopened, 900).unwrap().remaining_seconds, 700);
        assert_eq!(load_focus(&reopened, 1700).unwrap().status, "completed");
        drop(reopened);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }
}
