import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** 独立窗口读取原生数据；事件只用于失效通知，不复制业务状态。 */
export function useNativeQuery<T>(command: string, args: Record<string, unknown>, events: string, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [subscriptionError, setSubscriptionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const request = useRef(0);
  const active = useRef(false);
  const argsKey = JSON.stringify(args);
  const refresh = useCallback(async () => {
    if (!active.current) return;
    const current = ++request.current;
    setLoading(true);
    try {
      const result = await invoke<T>(command, JSON.parse(argsKey));
      if (current === request.current) {
        setData(result);
        setError(null);
      }
    } catch (reason) {
      if (current === request.current) setError(String(reason));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [command, argsKey]);

  // 单写者直接采用提交结果，迟到的读取不得覆盖更新后的值。
  const accept = useCallback((value: T) => {
    request.current += 1;
    setData(value);
    setLoading(false);
    setError(null);
  }, []);

  useEffect(() => {
    // 保留上次内容供重新显示的第一帧使用；重新订阅成功后只读一次。
    if (!enabled) return;
    let disposed = false;
    active.current = true;
    setSubscriptionError(null);
    const removers: (() => void)[] = [];
    const names = events.split(' ').filter(Boolean);
    void Promise.all(names.map(async (name) => {
      try {
        const unlisten = await listen(name, () => { if (!disposed) void refresh(); });
        if (disposed) unlisten(); else removers.push(unlisten);
      } catch (reason) {
        if (!disposed) setSubscriptionError(`实时更新连接失败：${String(reason)}`);
      }
    })).then(() => { if (!disposed) void refresh(); });
    return () => {
      disposed = true;
      active.current = false;
      request.current += 1;
      removers.forEach((unlisten) => unlisten());
    };
  }, [refresh, events, enabled]);
  return { data, error: error ?? subscriptionError, loading, refresh, accept };
}
