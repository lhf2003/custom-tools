//! 查询使用最近一次启动统计快照。候选曝光次数按路径合并，异步提交。
use super::AppItem;
use crate::db::app_usage::{self, AppUsage};
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

type Counts = HashMap<String, (String, i64)>;

#[derive(Default)]
struct Pending {
    counts: Counts,
    scheduled: bool,
}

pub struct SearchUsage {
    db_path: PathBuf,
    ranking: Mutex<Option<(u64, Arc<Vec<AppUsage>>)>>,
    pending: Mutex<Pending>,
    writing: Mutex<()>,
}

impl SearchUsage {
    pub fn new(db_path: PathBuf) -> Self {
        Self {
            db_path,
            ranking: Mutex::new(None),
            pending: Mutex::default(),
            writing: Mutex::new(()),
        }
    }

    pub fn ranking(&self) -> rusqlite::Result<Arc<Vec<AppUsage>>> {
        let mut cache = self.ranking.lock().unwrap_or_else(|e| e.into_inner());
        let revision = app_usage::ranking_revision();
        if let Some((current, entries)) = cache.as_ref() {
            if *current == revision {
                return Ok(entries.clone());
            }
        }
        let conn = Connection::open(&self.db_path)?;
        let entries = Arc::new(app_usage::get_all_usage(&conn)?);
        *cache = Some((revision, entries.clone()));
        Ok(entries)
    }

    pub fn record(self: &Arc<Self>, results: &[AppItem]) {
        if results.is_empty() {
            return;
        }
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        let schedule = !pending.scheduled;
        pending.scheduled = true;
        accumulate(&mut pending.counts, results);
        drop(pending);
        if schedule {
            let usage = self.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(500)).await;
                let _ = tokio::task::spawn_blocking(move || usage.flush()).await;
            });
        }
    }

    pub fn flush(&self) {
        // 退出时和定时器共用此入口。等待正在写入的批次，不在数据库操作期间锁住查询。
        let _writer = self.writing.lock().unwrap_or_else(|e| e.into_inner());
        let Pending { counts, .. } =
            std::mem::take(&mut *self.pending.lock().unwrap_or_else(|e| e.into_inner()));
        if counts.is_empty() {
            return;
        }
        if let Err(error) =
            Connection::open(&self.db_path).and_then(|mut conn| save_counts(&mut conn, &counts))
        {
            log::warn!("Failed to persist search statistics: {error}");
            // 事务整体回滚。和写入期间的新曝光合并，下一次查询或正常退出再试。
            let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            for (path, (name, count)) in counts {
                pending.counts.entry(path).or_insert((name, 0)).1 += count;
            }
        }
    }
}

fn accumulate(pending: &mut Counts, results: &[AppItem]) {
    for app in results.iter().take(5) {
        let entry = pending
            .entry(app.path.clone())
            .or_insert_with(|| (app.name.clone(), 0));
        entry.1 += 1;
    }
}

fn save_counts(conn: &mut Connection, counts: &Counts) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    for (path, (name, count)) in counts {
        app_usage::record_search(&tx, path, name, *count)?;
    }
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_write_retries_once_and_launch_and_delete_invalidate_ranking() {
        let path = std::env::temp_dir().join(format!(
            "flowhub-usage-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let usage = SearchUsage::new(path.clone());
        let conn = Connection::open(&path).unwrap();
        usage
            .pending
            .lock()
            .unwrap()
            .counts
            .insert("app".into(), ("Name".into(), 3));
        usage.flush(); // 表尚不存在，整个批次应保留。
        assert!(!usage.pending.lock().unwrap().scheduled);
        conn.execute_batch(
            "CREATE TABLE app_usage(path TEXT PRIMARY KEY, name TEXT,
            search_count INTEGER DEFAULT 0, launch_count INTEGER DEFAULT 0, last_launch INTEGER,
            updated_at DATETIME)",
        )
        .unwrap();
        usage.flush();
        usage.flush();
        let first = usage.ranking().unwrap();
        assert_eq!(first[0].search_count, 3);
        assert_eq!(first[0].launch_count, 0);
        app_usage::record_launch(&conn, "app", "Name").unwrap();
        assert_eq!(usage.ranking().unwrap()[0].launch_count, 1);
        app_usage::delete_by_path(&conn, "APP").unwrap();
        assert!(usage.ranking().unwrap().is_empty());
        drop(conn);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn batching_keeps_the_top_five_per_query_and_preserves_launch_count() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_usage(path TEXT PRIMARY KEY, name TEXT,
            search_count INTEGER DEFAULT 0, launch_count INTEGER DEFAULT 0, last_launch INTEGER,
            updated_at DATETIME)",
        )
        .unwrap();
        let apps: Vec<_> = (0..6)
            .map(|i| AppItem {
                name: i.to_string(),
                path: i.to_string(),
                icon: None,
                pinyin_initials: String::new(),
            })
            .collect();
        app_usage::record_launch(&conn, "0", "0").unwrap();
        let mut pending = Counts::new();
        accumulate(&mut pending, &apps);
        accumulate(&mut pending, &apps);
        assert_eq!(pending.len(), 5);
        save_counts(&mut conn, &pending).unwrap();
        let usage = app_usage::get_usage(&conn, "0").unwrap().unwrap();
        assert_eq!((usage.search_count, usage.launch_count), (2, 1));
        assert!(app_usage::get_usage(&conn, "5").unwrap().is_none());
    }
}
