import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Activity, AlertCircle, ArrowUpRight, Check, Clipboard, Copy, File, FileImage,
  FolderOpen, LayoutGrid, Loader2, Minus, PackageOpen, Pause, Pin, Play,
  Plus, RotateCcw, Search, Settings, StickyNote, Trash2, X,
} from 'lucide-react';
import type { WorkbenchItem, WorkbenchSnapshot } from './types';
import type { ResidentStatus, WorkbenchWindowState } from './native';
import type { ClipboardItemData } from '../clipboard/types';
import { useNativeQuery } from '@/hooks/useNativeQuery';
import { formatFocusTime, remainingFocusSeconds } from './focus';

interface Memo { id: number; content: string; status: 'pending' | 'done' | 'dismissed'; due_date: string | null; tag: string | null }
interface RecentApp { name: string; path: string; icon: string | null; pinyin_initials: string }
interface RecentFile { name: string; path: string }
type Source = 'stash' | 'clipboard' | 'files';
type Dialog = { kind: 'text' } | { kind: 'detail'; item: WorkbenchItem } | { kind: 'remove'; item: WorkbenchItem } | { kind: 'settings' };
const SOURCES = [['stash', '中转站'], ['clipboard', '剪贴板'], ['files', '常用文件']] as const;

function MaterialDialog({ title, onClose, busy = false, error, children }: { title: string; onClose: () => void; busy?: boolean; error: string | null; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const trigger = document.activeElement;
    const element = ref.current;
    element?.showModal();
    element?.querySelector<HTMLElement>('textarea, input:not([type="checkbox"])')?.focus();
    return () => {
      element?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
      else document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    };
  }, []);
  return <dialog ref={ref} className="wb-dialog" aria-labelledby={titleId} aria-busy={busy} onKeyDown={(event) => { if (event.nativeEvent.isComposing && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); } }} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="wb-dialog-heading"><h2 id={titleId}>{title}</h2><button type="button" className="wb-icon-button" aria-label="关闭对话框" disabled={busy} onClick={onClose}><X size={18} /></button></div>
    {error && <div className="wb-message wb-error" role="alert"><AlertCircle size={16} /><span>{error}</span></div>}
    {children}
  </dialog>;
}

export function WorkbenchApp() {
  const snapshot = useNativeQuery<WorkbenchSnapshot>('get_workbench_snapshot', {}, 'workbench:changed workbench:window-state');
  const memos = useNativeQuery<Memo[]>('list_memos', { limit: 200 }, 'memo:changed workbench:window-state');
  const recentApps = useNativeQuery<RecentApp[]>('get_recent_apps', { limit: 6 }, 'window:shown workbench:window-state');
  const clipboard = useNativeQuery<ClipboardItemData[]>('get_clipboard_history', { query: { limit: 20, offset: 0 } }, 'clipboard-updated workbench:window-state');
  const recentFiles = useNativeQuery<RecentFile[]>('get_frequent_files', { limit: 20 }, 'window:shown workbench:window-state');
  const resident = useNativeQuery<ResidentStatus>('get_resident_status', {}, 'workbench:placement');
  const windowState = useNativeQuery<WorkbenchWindowState>('get_workbench_window_state', {}, 'workbench:window-state');
  const [source, setSource] = useState<Source>('stash');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [text, setText] = useState('');
  const [todo, setTodo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [dragging, setDragging] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [note, setNote] = useState('');
  const [noteState, setNoteState] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const [noteFocused, setNoteFocused] = useState(false);
  const noteDraft = useRef('');
  const noteSaved = useRef('');
  const noteSaving = useRef<Promise<boolean> | null>(null);
  const noteError = useRef<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const operation = useRef(false);
  const nativeDialog = useRef(false);
  const interactionHolds = useRef(new Set<string>());
  const holdQueue = useRef<Promise<void>>(Promise.resolve());
  const { refresh: refreshSnapshot } = snapshot;

  const syncInteractionHold = useCallback(() => {
    const hold = interactionHolds.current.size > 0;
    const pending = holdQueue.current.catch(() => undefined).then(() => invoke<void>('set_workbench_interaction_hold', { hold }));
    holdQueue.current = pending;
    return pending;
  }, []);
  const setInteractionHold = useCallback((reason: string, held: boolean) => {
    if (interactionHolds.current.has(reason) === held) return holdQueue.current;
    if (held) interactionHolds.current.add(reason); else interactionHolds.current.delete(reason);
    return syncInteractionHold();
  }, [syncInteractionHold]);

  useEffect(() => {
    void setInteractionHold('editor', noteFocused || noteState !== 'saved').catch((reason) => setError(String(reason)));
  }, [noteFocused, noteState, setInteractionHold]);
  useEffect(() => {
    void setInteractionHold('dialog', dialog !== null).catch((reason) => setError(String(reason)));
  }, [dialog, setInteractionHold]);
  useEffect(() => {
    void setInteractionHold('operation', busy).catch((reason) => setError(String(reason)));
  }, [busy, setInteractionHold]);
  useEffect(() => {
    if (windowState.data?.visible) void syncInteractionHold().catch((reason) => setError(String(reason)));
  }, [windowState.data, syncInteractionHold]);

  useEffect(() => {
    const content = snapshot.data?.quick_note.content;
    if (content === undefined || noteSaving.current || noteDraft.current !== noteSaved.current) return;
    noteSaved.current = content;
    noteDraft.current = content;
    setNote(content);
  }, [snapshot.data?.quick_note.content]);

  const saveNote = useCallback((): Promise<boolean> => {
    if (noteTimer.current) clearTimeout(noteTimer.current);
    if (noteSaving.current) return noteSaving.current;
    const save = async () => {
      try {
        while (noteDraft.current !== noteSaved.current) {
          const content = noteDraft.current;
          setNoteState('saving');
          const committed = await invoke<WorkbenchSnapshot>('workbench_save_note', { content });
          noteSaved.current = committed.quick_note.content;
          // The mutation response may predate another item's update. Refresh
          // after committing, invalidating older reads without replacing them.
          await refreshSnapshot();
        }
        setNoteState('saved');
        const resolvedError = noteError.current;
        if (resolvedError) setError((current) => current === resolvedError ? null : current);
        noteError.current = null;
        return true;
      } catch (reason) {
        setNoteState('error');
        const message = `便签尚未保存：${String(reason)}`;
        noteError.current = message;
        setError(message);
        return false;
      }
    };
    const promise = save().finally(() => { noteSaving.current = null; });
    noteSaving.current = promise;
    return promise;
  }, [refreshSnapshot]);

  useEffect(() => {
    const onBlur = () => { setNoteFocused(false); void saveNote(); };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [saveNote]);

  const run = useCallback(async (action: () => Promise<unknown>, success?: string) => {
    if (operation.current) return false;
    operation.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      if (success) setNotice(success);
      return true;
    } catch (reason) {
      setError(String(reason));
      return false;
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }, []);

  const closeWorkbench = useCallback(async () => {
    if (nativeDialog.current || operation.current) return;
    if (await saveNote()) {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      setNoteFocused(false);
      await run(() => invoke('hide_workbench'));
    }
  }, [run, saveNote]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    const frame = requestAnimationFrame(() => { void invoke('workbench_ready').catch((reason) => setError(String(reason))); });
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void Promise.resolve().then(() => getCurrentWebviewWindow().onDragDropEvent(({ payload }) => {
      if (disposed) return;
      if (payload.type === 'enter' || payload.type === 'over') setDragging(true);
      else if (payload.type === 'leave') setDragging(false);
      else if (payload.type === 'drop') {
        setDragging(false);
        setSource('stash');
        void run(() => invoke('workbench_add_files', { paths: payload.paths }), '已收进中转站，原文件保持原位置');
      }
    })).then((remove) => { if (disposed) remove(); else unlisten = remove; }).catch((reason) => { if (!disposed) setError(`工作台窗口连接失败：${String(reason)}`); });
    return () => {
      disposed = true;
      clearInterval(timer);
      cancelAnimationFrame(frame);
      if (noteTimer.current) clearTimeout(noteTimer.current);
      unlisten?.();
    };
  }, [run]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void Promise.resolve().then(() => getCurrentWebviewWindow().listen('workbench:close-requested', () => {
      if (!disposed) void closeWorkbench();
    })).then((remove) => {
      if (disposed) remove(); else unlisten = remove;
    }).catch((reason) => {
      if (!disposed) setError(`工作台关闭事件连接失败：${String(reason)}`);
    });
    return () => { disposed = true; unlisten?.(); };
  }, [closeWorkbench]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || nativeDialog.current || dialog) return;
      if (event.key === 'Escape' && !dialog && !event.defaultPrevented) {
        event.preventDefault();
        void closeWorkbench();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        void run(() => invoke('show_launcher'));
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [closeWorkbench, dialog, run]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3600);
    return () => clearTimeout(timer);
  }, [notice]);

  async function chooseFiles(item?: WorkbenchItem, directory = false) {
    if (nativeDialog.current || operation.current) return;
    nativeDialog.current = true;
    try {
      await setInteractionHold('native-dialog', true);
      const selected = await open({ multiple: !item, directory, title: item ? '重新定位原文件' : directory ? '选择要暂存的文件夹' : '选择要暂存的文件' });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      const success = await run(() => item
        ? invoke('workbench_relocate_file', { id: item.id, path: paths[0] })
        : invoke('workbench_add_files', { paths }), item ? '文件引用已更新' : '已保存文件引用');
      if (success) { setDialog((current) => current?.kind === 'detail' && current.item.id === item?.id ? null : current); setSource('stash'); }
    } catch (reason) { setError(String(reason)); }
    finally {
      nativeDialog.current = false;
      await setInteractionHold('native-dialog', false).catch((reason) => setError(String(reason)));
    }
  }

  async function openItem(item: WorkbenchItem) {
    if (item.is_missing) { setDialog({ kind: 'detail', item }); return; }
    if (item.kind === 'text') { setDialog({ kind: 'detail', item }); return; }
    await run(() => invoke('open_file', { path: item.path }));
  }

  async function addTodo(event: FormEvent) {
    event.preventDefault();
    if (!todo.trim()) return;
    const content = todo.trim();
    if (await run(() => invoke('create_companion_intent', { text: content }))) setTodo('');
  }

  const focus = snapshot.data?.focus;
  const seconds = remainingFocusSeconds(focus, now);
  const focusing = focus?.status === 'running' && seconds > 0;
  const completed = focus?.status === 'completed' || (focus?.status === 'running' && seconds === 0);
  const pending = memos.data?.filter((memo) => memo.status === 'pending') ?? [];
  const completedMemos = memos.data?.filter((memo) => memo.status === 'done').slice(0, 3) ?? [];
  const items = snapshot.data?.items ?? [];
  const pinned = windowState.data?.pinned ?? false;
  useEffect(() => {
    if (focus?.status === 'running' && seconds === 0) void refreshSnapshot();
  }, [focus?.status, seconds, refreshSnapshot]);

  return <div className="wb-shell">
    <header className="wb-toolbar" data-tauri-drag-region>
      <div className="wb-brand" data-tauri-drag-region><span className="wb-logo"><LayoutGrid size={18} /></span><h1 data-tauri-drag-region>工作台</h1></div>
      <button className="wb-search" aria-label="搜索应用与工具" onClick={() => { void run(() => invoke('show_launcher')); }}><Search size={17} /><span>搜索应用与工具</span><kbd>Alt Space</kbd></button>
      <div className="wb-window-actions">
        <button className="wb-icon-button" aria-label="打开系统监控" title="系统监控 · 重新打开可恢复鼠标操作" onClick={() => { void run(() => invoke('show_system_monitor')); }}><Activity size={17} /></button>
        <button className="wb-icon-button" aria-label="工作台设置" title="工作台设置" onClick={() => setDialog({ kind: 'settings' })}><Settings size={17} /></button>
        <button className="wb-icon-button" aria-label={pinned ? '取消固定展开' : '固定展开'} aria-pressed={pinned} title={pinned ? '取消固定展开' : '固定展开'} onClick={() => { void run(() => invoke('set_workbench_pinned', { pinned: !pinned })); }}><Pin size={17} /></button>
        <span className="wb-divider" />
        <button className="wb-icon-button" aria-label="收起工作台" title="收起 · Esc" onClick={() => { void closeWorkbench(); }}><Minus size={18} /></button>
      </div>
    </header>

    {error && <div className="wb-message wb-error" role="alert"><AlertCircle size={16} /><span>{error}</span><button aria-label="关闭错误提示" onClick={() => setError(null)}><X size={15} /></button></div>}
    {snapshot.error && <div className="wb-message wb-error" role="alert"><AlertCircle size={16} /><span>工作台数据加载失败。请在 FlowHub 桌面应用中打开，或重试连接。</span><button onClick={() => { void snapshot.refresh(); }}>重试</button></div>}

    <main className={`wb-content ${dragging ? 'is-dragging' : ''}`}>
      <div className="wb-upper-grid">
        <section className="wb-shelf wb-surface" aria-label="内容中转站">
          <div className="wb-section-toolbar">
            <div className="wb-tabs" role="tablist" aria-label="内容来源">
              {SOURCES.map(([id, label], index) => <button key={id} role="tab" tabIndex={source === id ? 0 : -1} aria-selected={source === id} aria-controls="wb-source-panel" id={`wb-tab-${id}`} onClick={() => setSource(id)} onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                const next = event.key === 'ArrowRight' ? (index + 1) % SOURCES.length : event.key === 'ArrowLeft' ? (index + SOURCES.length - 1) % SOURCES.length : event.key === 'Home' ? 0 : event.key === 'End' ? SOURCES.length - 1 : -1;
                if (next < 0) return;
                event.preventDefault();
                setSource(SOURCES[next][0]);
                document.getElementById(`wb-tab-${SOURCES[next][0]}`)?.focus();
              }}>{label}{id === 'stash' && <span>{items.length}</span>}</button>)}
            </div>
            <button className="wb-icon-button" title="收进一段文字" aria-label="收进一段文字" disabled={busy || !snapshot.data} onClick={() => { setText(''); setDialog({ kind: 'text' }); }}><Plus size={17} /></button>
          </div>
          <div className="wb-source-list" role="tabpanel" tabIndex={0} id="wb-source-panel" aria-labelledby={`wb-tab-${source}`}>
            {source === 'stash' && <>
              {!snapshot.data && !snapshot.error && <div className="wb-empty"><Loader2 className="wb-spinner" size={22} /><p>正在读取中转站…</p></div>}
              {snapshot.data && items.length === 0 && <div className="wb-empty"><PackageOpen size={30} strokeWidth={1.2} /><strong>先放在这里，稍后再用</strong><p>拖入文件，或收进一段文字。</p></div>}
              <ul className="wb-file-list">{items.map((item) => <li key={item.id} className="wb-file-row">
                <button className="wb-file-main" title={item.path ?? item.title} onClick={() => { void openItem(item); }}>
                  <span className={`wb-file-symbol ${item.kind}`}>{item.kind === 'text' ? <StickyNote size={22} /> : item.kind === 'image' ? <FileImage size={22} /> : <File size={22} />}</span>
                  <span className="wb-file-copy"><strong>{item.title}</strong><small>{item.is_missing ? (item.kind === 'file' ? '原文件已移动，点击重新定位' : '已保存的图片丢失，请重新收纳') : item.kind === 'file' ? '原文件引用' : '已保存到应用'}</small></span>
                  {item.is_missing && <AlertCircle size={16} className="wb-warning" />}
                </button>
                <button className="wb-icon-button" aria-label={`${item.is_pinned ? '取消固定' : '固定'} ${item.title}`} aria-pressed={item.is_pinned} disabled={busy} onClick={() => { void run(() => invoke('workbench_set_item_pinned', { id: item.id, pinned: !item.is_pinned })); }}><Pin size={14} /></button>
                <button className="wb-icon-button wb-row-delete" aria-label={`移除 ${item.title}`} disabled={busy} onClick={() => setDialog({ kind: 'remove', item })}><Trash2 size={14} /></button>
              </li>)}</ul>
            </>}
            {source === 'clipboard' && <>
              {clipboard.error ? <div className="wb-empty"><p>剪贴板加载失败</p><button className="wb-button" onClick={() => { void clipboard.refresh(); }}>重试</button></div> : !clipboard.data ? <div className="wb-empty" role="status"><Loader2 className="wb-spinner" size={22} /><p>正在读取剪贴板…</p></div> : clipboard.data.length === 0 ? <div className="wb-empty"><Clipboard size={28} /><p>复制过的内容会出现在这里</p></div> : <ul className="wb-file-list">{clipboard.data?.map((item) => <li key={item.id} className="wb-file-row"><span className="wb-file-symbol"><Clipboard size={20} /></span><div className="wb-file-copy"><strong>{item.content_type === 'image' ? '剪贴板图片' : item.content.replace(/\s+/g, ' ').slice(0, 100)}</strong><small>{item.source_app || '剪贴板'} · {item.content_type === 'text' ? '文字' : item.content_type === 'image' ? '图片' : item.content_type === 'file' ? '文件' : '暂不支持收纳的内容'}</small></div><button className="wb-icon-button" aria-label={`收藏剪贴板条目 ${item.id}`} title={['text', 'image', 'file'].includes(item.content_type) ? '收进中转站' : '暂不支持收纳此类内容'} disabled={busy || !['text', 'image', 'file'].includes(item.content_type)} onClick={() => { void run(() => invoke('workbench_collect_clipboard', { id: item.id }), '已收进中转站'); }}><Plus size={17} /></button></li>)}</ul>}
            </>}
            {source === 'files' && <>
              {recentFiles.error ? <div className="wb-empty"><p>常用文件加载失败</p><button className="wb-button" onClick={() => { void recentFiles.refresh(); }}>重试</button></div> : !recentFiles.data ? <div className="wb-empty" role="status"><Loader2 className="wb-spinner" size={22} /><p>正在读取常用文件…</p></div> : recentFiles.data.length === 0 ? <div className="wb-empty"><FolderOpen size={28} /><p>在 FlowHub 中打开的文件会出现在这里</p></div> : <ul className="wb-file-list">{recentFiles.data?.map((file) => <li key={file.path} className="wb-file-row"><button className="wb-file-main" onClick={() => { void run(() => invoke('open_file', { path: file.path })); }}><span className="wb-file-symbol file"><File size={21} /></span><span className="wb-file-copy"><strong>{file.name}</strong><small title={file.path}>{file.path}</small></span></button><button className="wb-icon-button" aria-label={`将 ${file.name} 收进中转站`} disabled={busy} onClick={() => { void run(() => invoke('workbench_add_files', { paths: [file.path] }), '已收进中转站'); }}><Plus size={17} /></button></li>)}</ul>}
            </>}
          </div>
          <div className="wb-drop-zone"><Plus size={16} /><span>{dragging ? '松开，保存文件引用' : '拖入文件或文件夹，暂时放在这里'}</span><button disabled={busy || !snapshot.data} onClick={() => { void chooseFiles(); }}>选择文件</button><button disabled={busy || !snapshot.data} onClick={() => { void chooseFiles(undefined, true); }}>文件夹</button></div>
          <p className="wb-source-note">文件保留原位置 · 文字和剪贴板图片由应用保存</p>
        </section>

        <section className="wb-todos wb-surface" aria-label="待办事项">
          <div className="wb-section-toolbar"><h2>接下来要做</h2><button className="wb-text-button" onClick={() => { void run(() => invoke('workbench_open_main_view', { view: 'memo' })); }}>全部待办 <ArrowUpRight size={14} /></button></div>
          <div className="wb-todo-list">
            {memos.error ? <div className="wb-empty"><p>待办加载失败</p><button className="wb-button" onClick={() => { void memos.refresh(); }}>重试</button></div> : pending.length === 0 && completedMemos.length === 0 ? <div className="wb-empty"><Check size={28} strokeWidth={1.3} /><p>{memos.data ? '今天，从一件小事开始' : '正在读取待办…'}</p></div> : [...pending, ...completedMemos].map((memo) => <div className={`wb-todo ${memo.status === 'done' ? 'is-done' : ''}`} key={memo.id}><button className="wb-check" aria-label={`${memo.status === 'done' ? '标为未完成' : '完成'}：${memo.content}`} aria-pressed={memo.status === 'done'} disabled={busy} onClick={() => { void run(() => invoke('set_memo_status', { id: memo.id, status: memo.status === 'done' ? 'pending' : 'done' })); }}>{memo.status === 'done' && <Check size={12} />}</button><span>{memo.content}<small>{[memo.tag, memo.due_date].filter(Boolean).join(' · ') || (memo.status === 'done' ? '已完成' : '待完成')}</small></span></div>)}
          </div>
          <form className="wb-todo-form" onSubmit={(event) => { void addTodo(event); }}><Plus size={17} /><input aria-label="新的待办" onKeyDown={(event) => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }} placeholder="添加待办，按 Enter 记下" value={todo} onChange={(event) => setTodo(event.target.value)} maxLength={2000} disabled={busy} /><button aria-label="添加待办" disabled={busy || !todo.trim()}><ArrowUpRight size={17} /></button></form>
        </section>
      </div>

      <div className="wb-lower-grid">
        <section className="wb-focus wb-widget" aria-label="专注计时"><div className="wb-widget-heading"><h2>留一段专注</h2><span>{focusing ? '进行中' : completed ? '已完成' : focus?.status === 'paused' ? '已暂停' : '25 分钟'}</span></div><div className="wb-focus-time" aria-live="off">{focus ? formatFocusTime(seconds) : '—:—'}</div><p>{focusing ? '把注意力，留给眼前这一件事。' : completed ? '这一段完成了，起身休息一下。' : '准备好了，就从这一刻开始。'}</p><div className="wb-focus-actions"><button className="wb-focus-primary" disabled={busy || !focus} onClick={() => { void run(() => invoke('workbench_focus_action', { action: focusing ? 'pause' : focus?.status === 'paused' ? 'resume' : 'start' })); }}>{focusing ? <Pause size={15} /> : <Play size={15} />}{focusing ? '暂停专注' : focus?.status === 'paused' ? '继续专注' : completed ? '再来一段' : '开始专注'}</button><button className="wb-icon-button" title="重置为 25 分钟" aria-label="重置专注计时" disabled={busy || !focus} onClick={() => { void run(() => invoke('workbench_focus_action', { action: 'reset' })); }}><RotateCcw size={16} /></button></div></section>
        <section className="wb-note wb-widget" aria-label="随手记"><div className="wb-widget-heading"><h2>随手记</h2><StickyNote size={16} /></div><textarea aria-label="便签内容，编辑后自动保存" placeholder="记下突然想到的事…" maxLength={20000} value={note} disabled={!snapshot.data} onFocus={() => setNoteFocused(true)} onBlur={() => { setNoteFocused(false); void saveNote(); }} onChange={(event) => { noteDraft.current = event.target.value; setNote(event.target.value); setNoteState('dirty'); if (noteTimer.current) clearTimeout(noteTimer.current); noteTimer.current = setTimeout(() => { void saveNote(); }, 700); }} /><div className="wb-note-footer"><span role="status">{!snapshot.data ? '等待连接' : noteState === 'saved' ? '已保存到本机' : noteState === 'saving' ? '正在保存…' : noteState === 'error' ? '保存失败' : '编辑中'}</span>{noteState === 'error' ? <button className="wb-text-button" onClick={() => { void saveNote(); }}>重试保存</button> : <span>{Array.from(note).length} 字</span>}</div></section>
        <section className="wb-launch wb-widget wb-surface" aria-label="快捷打开"><div className="wb-widget-heading"><h2>快捷打开</h2><button className="wb-icon-button" aria-label="搜索更多应用" onClick={() => { void run(() => invoke('show_launcher')); }}><Search size={17} /></button></div>{recentApps.error ? <div className="wb-empty"><p>常用应用加载失败</p><button className="wb-text-button" onClick={() => { void recentApps.refresh(); }}>重试</button></div> : !recentApps.data ? <div className="wb-empty" role="status"><Loader2 className="wb-spinner" size={22} /><p>正在读取最近应用…</p></div> : !recentApps.data.length ? <div className="wb-empty"><LayoutGrid size={27} strokeWidth={1.3} /><p>最近打开的应用，会留在这里</p><button className="wb-text-button" onClick={() => { void run(() => invoke('show_launcher')); }}>搜索应用 <ArrowUpRight size={14} /></button></div> : <div className="wb-app-grid">{recentApps.data.map((app) => <button key={app.path} title={app.name} onClick={() => { void run(() => app.path.startsWith('builtin://') ? invoke('workbench_open_main_view', { view: app.path.slice(10) }) : invoke('launch_app', { path: app.path, name: app.name })); }}>{app.icon ? <img src={app.icon} alt="" width={30} height={30} /> : <span className="wb-app-placeholder"><LayoutGrid size={23} /></span>}<span>{app.name}</span></button>)}</div>}</section>
      </div>
    </main>
    <footer className="wb-footer"><span><i />{items.length} 项中转内容 · {pending.length} 项待办</span><span className="wb-native-state">{resident.data?.available ? '任务栏入口已连接' : resident.data?.enabled === false ? '任务栏入口已停用' : '任务栏入口等待连接'}</span><button onClick={() => setDialog({ kind: 'settings' })}>入口设置</button></footer>
    {notice && <div className="wb-toast" role="status"><Check size={15} />{notice}</div>}

    {dialog?.kind === 'text' && <MaterialDialog busy={busy} error={error} title="收进一段文字" onClose={() => setDialog(null)}><form onSubmit={(event) => { event.preventDefault(); if (!text.trim()) return; void run(() => invoke('workbench_add_text', { text }), '已收进中转站').then((saved) => { if (saved) { setDialog((current) => current === dialog ? null : current); setSource('stash'); } }); }}><textarea className="wb-text-entry" aria-label="要保存的文字" disabled={busy} value={text} onChange={(event) => setText(event.target.value)} placeholder="想法、链接，或稍后要用的内容…" maxLength={100000} /><div className="wb-dialog-actions"><button type="button" className="wb-button" disabled={busy} onClick={() => setDialog(null)}>取消</button><button className="wb-button primary" disabled={busy || !text.trim()}>保存</button></div></form></MaterialDialog>}
    {dialog?.kind === 'remove' && <MaterialDialog busy={busy} error={error} title="从中转站移除" onClose={() => setDialog(null)}><div className="wb-dialog-body"><p>{dialog.item.title}</p><p className="wb-secondary">{dialog.item.kind === 'file' ? '只移除这条引用，原文件保持原位置。' : '这条内容保存在应用内，移除后不能恢复。'}</p></div><div className="wb-dialog-actions"><button className="wb-button" disabled={busy} onClick={() => setDialog(null)}>取消</button><button className="wb-button danger" disabled={busy} onClick={() => { void run(() => invoke('workbench_remove_item', { id: dialog.item.id }), '已移除').then((removed) => { if (removed) setDialog((current) => current === dialog ? null : current); }); }}>移除</button></div></MaterialDialog>}
    {dialog?.kind === 'detail' && <MaterialDialog busy={busy} error={error} title={dialog.item.is_missing ? (dialog.item.kind === 'file' ? '重新定位文件引用' : '已保存的图片丢失') : dialog.item.title} onClose={() => setDialog(null)}><div className="wb-dialog-body">{dialog.item.kind === 'image' && dialog.item.path && !dialog.item.is_missing ? <img className="wb-preview-image" src={convertFileSrc(dialog.item.path)} alt={dialog.item.title} /> : <p className="wb-preview-text">{dialog.item.text ?? dialog.item.path}</p>}{dialog.item.is_missing && <p className="wb-secondary">{dialog.item.kind === 'file' ? '原位置已不可用，请选择新的文件或文件夹位置。' : '应用保存的图片已不存在，请从剪贴板重新收纳图片。'}</p>}</div><div className="wb-dialog-actions">{dialog.item.is_missing && dialog.item.kind === 'file' ? <><button className="wb-button" disabled={busy} onClick={() => { void chooseFiles(dialog.item, true); }}>选择文件夹</button><button className="wb-button primary" disabled={busy} onClick={() => { void chooseFiles(dialog.item); }}>选择文件</button></> : dialog.item.text && <button className="wb-button primary" disabled={busy} onClick={() => { void run(() => invoke('copy_text_to_clipboard', { text: dialog.item.text }), '已复制'); }}><Copy size={15} />复制文字</button>}</div></MaterialDialog>}
    {dialog?.kind === 'settings' && <MaterialDialog busy={busy} error={error} title="工作台与常驻入口" onClose={() => setDialog(null)}><div className="wb-dialog-body"><label className="wb-setting" htmlFor="wb-resident-enabled" aria-label="任务栏内常驻入口"><span><strong>任务栏内常驻入口</strong><small>实验性功能 · 自动跟随主任务栏的位置与可用空间</small></span><input id="wb-resident-enabled" type="checkbox" checked={resident.data?.enabled ?? false} disabled={busy || !resident.data} onChange={(event) => { void run(() => invoke('set_resident_enabled', { enabled: event.target.checked })); }} /></label><p className="wb-secondary">{resident.data?.reason || (resident.data?.available ? '入口已嵌入主任务栏。Windows 更新后可能需要适配。' : '正在连接任务栏。')}</p><div className="wb-setting"><span><strong>快捷搜索</strong><small>独立打开应用、工具和插件</small></span><kbd>Alt Space</kbd></div><p className="wb-secondary">空间不足时自动缩小入口；无法安全放置时隐藏入口，不覆盖任务栏按钮。</p></div><div className="wb-dialog-actions"><button className="wb-button" onClick={() => { void run(() => invoke('workbench_open_main_view', { view: 'settings' })); }}>全部设置 <ArrowUpRight size={14} /></button><button className="wb-button primary" disabled={busy} onClick={() => setDialog(null)}>完成</button></div></MaterialDialog>}
  </div>;
}
