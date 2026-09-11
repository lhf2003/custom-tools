// 聊天 markdown 原子渲染器（AssistantContent 与 A2UI Text 共用）：
// - MdLink：链接一律外部浏览器打开（WebView2 里 <a> 默认行为会把应用导航走）；
//   仅放行 http(s)，其余协议按纯文本渲染（react-markdown 的 urlTransform 已挡一道，这里双保险）
// - MdImage：图片渲染复用 A2UI 的 URL 策略（url.ts 单一真源）——https 直渲、
//   本地绝对路径 convertFileSrc、被安全策略拦截的给占位而非破图

import { useState, type ComponentPropsWithoutRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ImageOff } from 'lucide-react';
import { resolveA2uiUrl } from './a2ui/components/url';

export function MdLink({ href, children }: ComponentPropsWithoutRef<'a'>) {
  const url = (href ?? '').trim();
  if (!/^https?:\/\//i.test(url)) {
    // 非 http(s) 链接（含空 href）：不可点，文本保留
    return <span>{children}</span>;
  }
  return (
    <button
      type="button"
      onClick={() => invoke('open_external_url', { url }).catch(() => undefined)}
      className="text-indigo-300 hover:text-indigo-200 underline underline-offset-2 decoration-indigo-400/40 cursor-pointer break-all"
      title={url}
    >
      {children}
    </button>
  );
}

export function MdImage({ src, alt }: ComponentPropsWithoutRef<'img'>) {
  const [failed, setFailed] = useState(false);
  const raw = typeof src === 'string' ? src : '';
  const url = raw ? resolveA2uiUrl(raw) : null;
  if (!url || failed) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-app-text-tertiary bg-white/5 border border-white/10 rounded-lg px-2.5 py-1.5">
        <ImageOff className="w-3.5 h-3.5" />
        {alt ? `图片不可用：${alt}` : '图片不可用'}
      </span>
    );
  }
  return (
    <img
      src={url}
      alt={alt ?? ''}
      loading="lazy"
      onError={() => setFailed(true)}
      className="rounded-lg max-w-full max-h-56 my-1"
    />
  );
}
