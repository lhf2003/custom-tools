import { useState, useCallback, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';

export interface AppItem {
  name: string;
  path: string;
  icon?: string;
}

export function useSearch(query: string) {
  const [result, setResult] = useState<{ query: string; apps: AppItem[]; error: string | null } | null>(null);
  const pending = useRef<(() => Promise<AppItem[] | null>) | null>(null);

  useEffect(() => {
    setResult(null);
    if (!query) return;
    let disposed = false;
    let request: Promise<AppItem[] | null> | undefined;
    const search = async () => {
      try {
        const apps = '__TAURI__' in window ? await invoke<AppItem[]>('search_apps', { query }) : [];
        if (disposed) return null;
        setResult({ query, apps, error: null });
        return apps;
      } catch (err) {
        if (disposed) return null;
        console.error('Failed to search apps:', err);
        setResult({ query, apps: [], error: err instanceof Error ? err.message : String(err) });
        return [];
      } finally {
        if (!disposed) pending.current = null;
      }
    };

    // 回车和防抖定时器共用同一个请求，输入变化或卸载后丢弃迟到的响应。
    const run = () => (request ??= search());
    let submitted = false;
    pending.current = () => {
      if (submitted) return Promise.resolve(null);
      submitted = true;
      return run();
    };
    const timer = setTimeout(run, 150);
    return () => {
      disposed = true;
      pending.current = null;
      clearTimeout(timer);
    };
  }, [query]);

  const flushSearch = useCallback(() => pending.current?.(), []);

  const launchApp = useCallback(async (path: string, name: string) => {
    try {
      await invoke('launch_app', { path, name });
    } catch (err) {
      console.error('Failed to launch app:', err);
      // 抛回给调用方：启动失败时窗口必须保持可见并提示用户
      throw err;
    }
  }, []);

  const getRecentApps = useCallback(async (limit?: number) => {
    try {
      // Check if we're in Tauri environment
      if (typeof window !== 'undefined' && (window as unknown as { __TAURI__?: unknown }).__TAURI__) {
        const results = await invoke<AppItem[]>('get_recent_apps', { limit: limit ?? null });
        return results;
      }
      return [];
    } catch (err) {
      console.error('Failed to get recent apps:', err);
      return [];
    }
  }, []);

  // Record app usage for built-in tools (they don't go through launch_app)
  const recordAppUsage = useCallback(async (path: string, name: string) => {
    try {
      // Check if we're in Tauri environment
      if (typeof window !== 'undefined' && (window as unknown as { __TAURI__?: unknown }).__TAURI__) {
        await invoke('record_app_usage', { path, name });
      }
    } catch (err) {
      console.error('Failed to record app usage:', err);
    }
  }, []);

  return {
    apps: result?.query === query ? result.apps : [],
    searchError: result?.query === query ? result.error : null,
    flushSearch,
    launchApp,
    getRecentApps,
    recordAppUsage,
  };
}
