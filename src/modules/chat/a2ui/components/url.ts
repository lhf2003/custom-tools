import { convertFileSrc } from '@tauri-apps/api/core';

/**
 * A2UI 展示组件 URL 安全校验。
 * 仅允许白名单协议，防止模型返回的 URL 通过 img/video/audio 标签执行
 * javascript: 或加载本地文件等危险资源。
 *
 * 白名单：
 * - https: / http:
 * - asset:（Tauri 转换后的本地资源）
 * - data:image/*（仅图片，禁止 data:text/html 等）
 */
export function sanitizeA2uiUrl(url: string): string | null {
  if (!url) return null;
  try {
    const lower = url.trim().toLowerCase();
    if (lower.startsWith('https:') || lower.startsWith('http:') || lower.startsWith('asset:')) {
      return url;
    }
    if (lower.startsWith('data:image/')) {
      return url;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 模型给出的 url → 可渲染 url（Image/Video/AudioPlayer 与聊天 MdImage 共用）。
 * Windows 本地绝对路径（盘符或 UNC）经 convertFileSrc 转 asset: 协议再渲染；
 * 其余走白名单校验，被拦截返回 null（渲染层给占位，不破图）。
 */
export function resolveA2uiUrl(raw: string): string | null {
  const t = raw.trim();
  if (/^[a-zA-Z]:[\\/]/.test(t) || t.startsWith('\\\\')) {
    return convertFileSrc(t);
  }
  return sanitizeA2uiUrl(t);
}
