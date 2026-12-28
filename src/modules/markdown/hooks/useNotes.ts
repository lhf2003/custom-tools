import { useState, useEffect, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { NoteItemData } from '../types';
import { mountDocument, retrySave, setSelectedNote, useNoteDocument } from './noteDocument';

const LS_EXPANDED_FOLDERS = 'markdown:lastExpandedFolders';

// 模块级笔记树缓存：跨组件重挂载存活，进入即渲染、后台静默刷新（消灭重挂载「加载中...」闪帧）
let cachedNoteTree: NoteItemData[] | null = null;

function loadExpandedFolders(): Set<string> {
  try {
    const raw = localStorage.getItem(LS_EXPANDED_FOLDERS);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}

function saveExpandedFolders(folders: Set<string>) {
  try {
    localStorage.setItem(LS_EXPANDED_FOLDERS, JSON.stringify(Array.from(folders)));
  } catch {
    // ignore
  }
}

// Build a flattened path-to-items map for O(1) lookups
function buildPathIndex(items: NoteItemData[]): Map<string, NoteItemData[]> {
  const index = new Map<string, NoteItemData[]>();

  function traverse(items: NoteItemData[], parentPath: string) {
    index.set(parentPath, items);
    for (const item of items) {
      if (item.children && item.children.length > 0) {
        traverse(item.children, item.path);
      }
    }
  }

  traverse(items, '');
  return index;
}

export function useNotes() {
  const [notes, setNotes] = useState<NoteItemData[]>(cachedNoteTree ?? []);
  const document = useNoteDocument();
  useEffect(mountDocument, []);
  const [isLoading, setIsLoading] = useState(cachedNoteTree === null);
  const [error, setError] = useState<string | null>(null);
  const [expandedFolders, setExpandedFoldersState] = useState<Set<string>>(loadExpandedFolders);

  const setExpandedFolders = useCallback((updater: Set<string> | ((prev: Set<string>) => Set<string>)) => {
    setExpandedFoldersState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      saveExpandedFolders(next);
      return next;
    });
  }, []);

  // Load note tree（silent：挂载时有缓存的后台静默刷新——不闪 loading、失败不覆盖缓存渲染）
  const loadNoteTree = useCallback(async (silent = false) => {
    try {
      if (!silent) setIsLoading(true);
      const tree = await invoke<NoteItemData[]>('get_note_tree');
      setNotes(tree);
      cachedNoteTree = tree;
      setError(null);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : '加载笔记失败');
        console.error('Failed to load note tree:', err);
      }
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadNoteTree(cachedNoteTree !== null);
  }, [loadNoteTree]);

  // Build flattened path index for O(1) lookups
  const pathIndex = useMemo(() => buildPathIndex(notes), [notes]);

  const toggleFolder = (id: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // O(1) lookup using path index instead of O(n) recursive search
  const getItemsAtPath = useCallback((parentPath: string): NoteItemData[] => {
    return pathIndex.get(parentPath) || [];
  }, [pathIndex]);

  return {
    notes,
    setNotes,
    ...document,
    setSelectedNote,
    isLoading,
    error,
    setError,
    retrySave,
    expandedFolders,
    setExpandedFolders,
    loadNoteTree,
    toggleFolder,
    getItemsAtPath,
  };
}
