import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import { AUTO_SAVE_DELAY } from '../constants';
import type { NoteContentData } from '../types';

const LS_SELECTED_NOTE = 'markdown:lastSelectedNote';
const RETRY_DELAYS = [3000, 8000];

function loadSelectedNote(): string | null {
  try {
    return localStorage.getItem(LS_SELECTED_NOTE);
  } catch {
    return null;
  }
}

interface DocumentState {
  selectedNote: string | null;
  noteContent: NoteContentData | null;
  editorContent: string;
  revision: number;
  contentError: string | null;
  saveError: string | null;
  isSaving: boolean;
  isChangingPath: boolean;
}

// One editor per window. Keep the draft and outstanding write alive across
// view unmounts so a quick reopen cannot read an older version from disk.
export const useNoteDocument = create<DocumentState>(() => ({
  selectedNote: loadSelectedNote(),
  noteContent: null,
  editorContent: '',
  revision: 0,
  contentError: null,
  saveError: null,
  isSaving: false,
  isChangingPath: false,
}));
const { getState, setState } = useNoteDocument;

let selection = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let retries = 0;
let saving: Promise<boolean> | null = null;

function schedule(delay: number) {
  clearTimeout(timer);
  timer = setTimeout(() => { void flushNote(); }, delay);
}

// Compare the latest text to the last acknowledged write, including when
// undo happened while the previous request was still in flight.
async function saveChanges(): Promise<boolean> {
  setState({ isSaving: true, saveError: null });
  try {
    for (;;) {
      const { noteContent, editorContent } = getState();
      clearTimeout(timer);
      if (!noteContent || noteContent.content === editorContent) return true;
      await invoke('save_note', { request: { path: noteContent.path, content: editorContent } });
      setState({ noteContent: { ...noteContent, content: editorContent } });
      retries = 0;
    }
  } catch (error) {
    const { noteContent, editorContent } = getState();
    if (noteContent?.content === editorContent) return true;
    setState({ saveError: String(error) });
    if (retries < RETRY_DELAYS.length) schedule(RETRY_DELAYS[retries++]);
    return false;
  } finally {
    setState({ isSaving: false });
  }
}

export function flushNote(): Promise<boolean> {
  clearTimeout(timer);
  if (saving) return saving;
  const { noteContent, editorContent } = getState();
  if (!noteContent || noteContent.content === editorContent) return Promise.resolve(true);
  saving = saveChanges().finally(() => { saving = null; });
  return saving;
}

export function retrySave() {
  retries = 0;
  void flushNote();
}

export function editNote(path: string | null, content: string, expectedRevision?: number): boolean {
  const state = getState();
  if (state.noteContent?.path !== path || state.isChangingPath ||
      (expectedRevision !== undefined && state.revision !== expectedRevision)) return false;
  if (content === state.editorContent) return true;
  clearTimeout(timer);
  retries = 0;
  setState({ editorContent: content, revision: state.revision + 1, saveError: null });
  if (content !== state.noteContent.content) schedule(AUTO_SAVE_DELAY);
  return true;
}

function openNote(path: string | null) {
  const request = ++selection;
  retries = 0;
  setState({
    selectedNote: path, noteContent: null, editorContent: '', revision: getState().revision + 1,
    contentError: null, saveError: null,
  });
  try {
    if (path) localStorage.setItem(LS_SELECTED_NOTE, path);
    else localStorage.removeItem(LS_SELECTED_NOTE);
  } catch {
    // Storage is optional.
  }
  if (!path) return;
  void invoke<NoteContentData>('read_note', { path }).then(note => {
    if (request !== selection) return;
    setState({ noteContent: note, editorContent: note.content });
  }).catch(error => {
    if (request === selection) setState({ contentError: String(error) });
  });
}

export async function setSelectedNote(path: string | null) {
  const state = getState();
  if (state.isChangingPath) return;
  // Cancel an older navigation waiting on the same write, even for A → B → A.
  if (state.noteContent && path === state.selectedNote) {
    ++selection;
    return;
  }
  const request = ++selection;
  if (await flushNote() && request === selection && !getState().isChangingPath) openNote(path);
}

export function mountDocument() {
  const { selectedNote, noteContent, editorContent, isChangingPath } = getState();
  if (!isChangingPath && !saving && (!noteContent || noteContent.content === editorContent)) {
    openNote(selectedNote);
  }
  return () => {
    setState({ revision: getState().revision + 1 });
    void flushNote();
  };
}

// Serialize path changes against saves. On failure the original path and draft
// stay selected, and a pending retry can only target that original file.
export async function changeNotePath(source: string, change: () => Promise<string | null>) {
  const { selectedNote, noteContent, isChangingPath, revision } = getState();
  if (isChangingPath) throw new Error('正在更新笔记路径');
  // A pending switch must not resume halfway through moving the active note.
  if (noteContent) ++selection;
  const affected = selectedNote === source || selectedNote?.startsWith(source + '/');
  setState({ isChangingPath: true, revision: revision + 1 });
  try {
    if (affected && !await flushNote()) throw new Error('笔记未保存，操作已取消');
    const target = await change();
    if (affected && selectedNote) {
      const next = target === null ? null : target.replaceAll('\\', '/') + selectedNote.slice(source.length);
      openNote(next);
    }
  } finally {
    setState({ isChangingPath: false });
  }
}
