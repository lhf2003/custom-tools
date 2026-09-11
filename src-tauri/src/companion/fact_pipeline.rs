//! remember_fact 两级流水线（D12 记忆系统并入一期）：
//! 向量召回 → 命中（score ≥ RECALL_THRESHOLD）走 LLM 裁决 ADD/UPDATE/NOOP；
//! 无命中直接写入。全链路隐身降级：Embedder/LLM 任一不可用 → 回落原 bigram 查重。
//!
//! 阈值不拍脑袋：每次 remember 的 top-score 与决策路径写进审计事件 source 字段
//! （格式 explicit|vec=0.83|llm:update），跑一段时间后按实测分布收阈值。
//!
//! facts 的向量索引：source='memory_fact', dedup_key='fact:{id}'（占用 source_ref），
//! remember/forget 后调 sync_fact_index 差异对账（未变更不重复 embed）。

use std::path::Path;
use std::sync::{Mutex, OnceLock};

use nervis_memory::chunk::Chunk;
use nervis_memory::sidecar::{MemoryEmbedder, SidecarEmbedder};
use nervis_memory::store::{self, DocMeta};
use rusqlite::Connection;

use super::{analyzer, db};
use crate::llm_provider::models::Scene;

/// 召回门槛初值：只决定「是否打扰 LLM」不决定正确性——偏低让 LLM 多裁几次,
/// 分数分布落审计后按实测收（标定依据见 llm_call_logs source=remember_fact_arbitrate）
/// ⚠️ 二期 N1 换 WeMM 后分数分布已变（新空间）, 阈值需按新分布重新标定（同一期 D9 教训）
pub(crate) const RECALL_THRESHOLD: f32 = 0.65;

/// LLM 裁决结果
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Verdict {
    Add,
    Update,
    Noop,
}

/// 进程级懒加载 Embedder 容器：永远就位；None = 尚未成功解析。
/// 失败不缓存（旧 OnceLock<Option<..>> 形态装完环境要重启才自愈）——下次调用自然重试
fn shared_embedder() -> &'static Mutex<Option<SidecarEmbedder>> {
    static EMB: OnceLock<Mutex<Option<SidecarEmbedder>>> = OnceLock::new();
    EMB.get_or_init(|| Mutex::new(None))
}

/// 锁定并确保 embedder 可用：None 时现场 resolve_default（sidecar 按需拉起）；
/// sidecar/模型/GPU 缺失时返回 None → 调用方回落降级（隐身降级, 语义与一期一致）
pub(crate) fn ensure_embedder() -> Option<std::sync::MutexGuard<'static, Option<SidecarEmbedder>>> {
    let mut guard = shared_embedder().lock().ok()?;
    if guard.is_none() {
        match SidecarEmbedder::resolve_default() {
            Ok(e) => *guard = Some(e),
            Err(err) => {
                log::warn!("fact_pipeline SidecarEmbedder 初始化失败: {err:#}");
                return None;
            }
        }
    }
    Some(guard)
}

/// embedder 是否已就绪（已解析成功）：供冷启动状态提示区分「首次拉起」与「已热」
pub(crate) fn embedder_ready() -> bool {
    shared_embedder().lock().map(|g| g.is_some()).unwrap_or(false)
}

/// 向量召回最相似的一条记忆事实：Some((fact_id, 当前文本, score))
/// 索引文本以 memory_facts 表为准（防索引漂移）
pub(crate) fn vector_recall(conn: &Connection, new_fact: &str) -> Option<(i64, String, f32)> {
    let mut guard = ensure_embedder()?;
    let emb = guard
        .as_mut()?
        .embed_query(new_fact)
        .map_err(|e| log::warn!("fact_pipeline embed_query 失败: {e:#}"))
        .ok()?;
    drop(guard);
    let hits = store::search(conn, &emb, 3, Some("memory_fact"))
        .map_err(|e| log::warn!("fact_pipeline 向量检索失败: {e:#}"))
        .ok()?;
    let top = hits.into_iter().next()?;
    let fact_id: i64 = top
        .item
        .source_ref
        .as_deref()?
        .strip_prefix("fact:")?
        .parse()
        .ok()?;
    let current_text: String = conn
        .query_row(
            "SELECT fact FROM memory_facts WHERE id = ?1",
            [fact_id],
            |r| r.get(0),
        )
        .ok()?;
    Some((fact_id, current_text, top.score))
}

/// 小模型裁决：新事实 vs 召回到的旧事实 → ADD/UPDATE/NOOP。
/// 调用登记 llm_call_logs（source=remember_fact_arbitrate）；失败由调用方回落 bigram
pub(crate) fn llm_arbitrate(
    db_path: &Path,
    new_fact: &str,
    old_fact: &str,
) -> Result<Verdict, String> {
    let prompt = format!(
        "你在维护一份关于用户的长期记忆清单。判断「新事实」相对「已有记忆」应采取的动作，只回答一个英文单词：\n\n\
         ADD —— 新事实与已有记忆是不同信息，应新增一条\n\
         UPDATE —— 新事实是对已有记忆的纠正或更新（同一主题），应覆盖旧条目\n\
         NOOP —— 新事实与已有记忆语义重复，无需写入\n\n\
         已有记忆：「{old_fact}」\n\
         新事实：「{new_fact}」\n\n\
         只回答 ADD、UPDATE 或 NOOP，不要解释。"
    );
    crate::llm::log_prompt("remember_fact_arbitrate", &prompt);
    let app_data = dirs::data_dir()
        .map(|d| d.join(crate::APP_DIR_NAME))
        .ok_or("无法定位 app_data")?;
    let db = db_path.to_path_buf();
    let reply = block_on_llm(analyzer::call_scene_model_llm_with_dir(
        &db,
        prompt,
        Scene::Companion,
        "remember_fact_arbitrate",
        &app_data,
    ))??;
    let upper = reply.trim().to_uppercase();
    if upper.contains("UPDATE") {
        Ok(Verdict::Update)
    } else if upper.contains("NOOP") {
        Ok(Verdict::Noop)
    } else if upper.contains("ADD") {
        Ok(Verdict::Add)
    } else {
        Err(format!("裁决回复无法解析: {}", reply.chars().take(40).collect::<String>()))
    }
}

/// MCP 进程是同步 stdio 循环（自建 runtime）；app 内场景通道已在 tokio 里
/// （block_in_place 借当前 runtime）。panic 一律收敛为 Err 回落 bigram,
/// 绝不让 MCP 进程死在裁决上（隐身降级原则）
fn block_on_llm<F: std::future::Future>(fut: F) -> Result<F::Output, String> {
    match tokio::runtime::Handle::try_current() {
        Ok(h) => std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            tokio::task::block_in_place(|| h.block_on(fut))
        }))
        .map_err(|_| "LLM 调用 panic".to_string()),
        Err(_) => {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| format!("创建 runtime 失败: {e}"))?;
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| rt.block_on(fut)))
                .map_err(|_| "LLM 调用 panic".to_string())
        }
    }
}

/// facts ↔ 向量索引差异对账：变更/新增才 embed，索引有而 facts 无的删行+向量。
/// remember/forget 后调用；Embedder 不可用时静默跳过（下次可用时自愈）。返回 (重写, 删除)。
pub(crate) fn sync_fact_index(conn: &mut Connection) -> (usize, usize) {
    // Embedder 不可用时静默跳过（下次可用时自愈）；现场解析，失败不缓存
    if ensure_embedder().is_none() {
        return (0, 0);
    }
    let facts = db::list_memory_facts(conn, 100_000).unwrap_or_default();
    let live: std::collections::HashSet<String> =
        facts.iter().map(|f| format!("fact:{}", f.id)).collect();

    // 删除索引里的孤儿（forget 的条目）
    let existing: Vec<(i64, String)> = conn
        .prepare("SELECT id, source_ref FROM memory_items WHERE source = 'memory_fact'")
        .and_then(|mut st| {
            let mapped = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            mapped.collect::<std::result::Result<Vec<_>, _>>()
        })
        .unwrap_or_default();
    let mut removed = 0;
    for (item_id, sref) in existing {
        if !live.contains(&sref) {
            let _ = conn.execute("DELETE FROM memory_vectors WHERE rowid = ?1", [item_id]);
            removed += conn
                .execute("DELETE FROM memory_items WHERE id = ?1", [item_id])
                .unwrap_or(0);
        }
    }

    // 只 embed 内容有变的（CASE-003: plan_index 统一承担哈希预检，命中块复用向量）
    let mut plans: Vec<(String, Vec<store::PlannedChunk>)> = Vec::new();
    let mut embed_texts: Vec<String> = Vec::new();
    for f in &facts {
        let key = format!("fact:{}", f.id);
        let planned = store::plan_index(
            conn,
            "memory_fact",
            &key,
            vec![Chunk { content: f.fact.clone(), embed_text: f.fact.clone() }],
        );
        let Ok(planned) = planned else { continue };
        for p in &planned {
            if p.reuse_rowid.is_none() {
                embed_texts.push(p.embed_text.clone());
            }
        }
        plans.push((key, planned));
    }
    if embed_texts.is_empty() {
        return (0, removed);
    }
    let Ok(mut guard) = shared_embedder().lock() else {
        return (0, removed);
    };
    // 上方 ensure_embedder 已成功解析；Some 一旦就位不会被重置，None 只可能是并发初始化的边界
    let Some(embedder) = guard.as_mut() else {
        return (0, removed);
    };
    let Ok(embs) = embedder.embed_documents(&embed_texts) else {
        return (0, removed);
    };
    drop(guard);
    let mut rewritten = 0;
    let mut emb_iter = embs.into_iter();
    for (key, planned) in plans {
        let mut embeddings = std::collections::HashMap::new();
        for p in &planned {
            if p.reuse_rowid.is_none() {
                let Some(v) = emb_iter.next() else { break };
                embeddings.insert(p.chunk_index, v);
            }
        }
        let meta = DocMeta {
            source: "memory_fact",
            source_ref: Some(&key),
            ..Default::default()
        };
        if let Ok(store::IndexOutcome::Indexed { .. }) =
            store::commit_index(conn, &meta, planned, &embeddings)
        {
            rewritten += 1;
        }
    }
    (rewritten, removed)
}
