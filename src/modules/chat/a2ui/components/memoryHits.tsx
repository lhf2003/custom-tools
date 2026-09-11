// MemoryHits：记忆搜索命中来源卡（memory_search 工具成功后后端直发，模型不可构造）。
// hits 从 A2UI 数据模型读（dataModel.hits = MemoryHitDto[]）：
// 点击走 memory_open（网页开浏览器/剪贴板图开文件/笔记跳视图/其余复制内容）。
// 与知识页 useMemoryOpen 的差异：聊天窗口不 hide_window——点开来源不该打断对话。

import { useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { ClipboardList, FileText, ImageOff, Search, Sparkles } from 'lucide-react';
import { Favicon } from '@/modules/memory/Favicon';
import type { MemoryHit } from '@/modules/memory/types';
import { useAppStore } from '@/stores/appStore';
import { useToastStore } from '@/stores/toastStore';
import { useA2ui } from '../render';

/** 来源小图标（无 favicon 的非网页来源）；网页来源一律 Favicon 领头 */
function SourceGlyph({ hit }: { hit: MemoryHit }) {
  const cls = 'w-3.5 h-3.5 shrink-0 text-app-text-tertiary';
  switch (hit.source) {
    case 'note':
      return <FileText className={cls} />;
    case 'memory_fact':
      return <Sparkles className={cls} />;
    case 'clipboard':
      return <ClipboardList className={cls} />;
    default:
      return <Favicon domain={hit.domain} />;
  }
}

/** 剪贴板图本地真预览；网页主图只存了向量（原图不回源），走 favicon 锚点形态 */
function HitThumb({ hit }: { hit: MemoryHit }) {
  const [failed, setFailed] = useState(false);
  if (hit.modality !== 'image') return <SourceGlyph hit={hit} />;
  if (hit.source === 'clipboard' && hit.image_path && !failed) {
    return (
      <img
        src={convertFileSrc(hit.image_path)}
        alt={hit.title ?? '剪贴板图片'}
        loading="lazy"
        onError={() => setFailed(true)}
        className="w-11 h-11 rounded-lg object-cover bg-white/5 shrink-0"
      />
    );
  }
  if (hit.source === 'clipboard') {
    return <ImageOff className="w-4 h-4 shrink-0 text-app-text-tertiary/60" />;
  }
  return <Favicon domain={hit.domain} />;
}

export function MemoryHits() {
  const { data } = useA2ui();
  const { addToast } = useToastStore();
  const setActiveView = useAppStore((s) => s.setActiveView);

  const raw = (data as { hits?: unknown } | undefined)?.hits;
  const hits = (Array.isArray(raw) ? raw : []) as MemoryHit[];
  if (hits.length === 0) return null;

  const openHit = async (hit: MemoryHit) => {
    try {
      const res = await invoke<{ action: string; content?: string }>('memory_open', {
        id: hit.id,
      });
      if (res.action === 'copy_content' && res.content) {
        await navigator.clipboard.writeText(res.content);
        addToast({
          type: 'success',
          title: '已复制',
          message: res.content.length > 50 ? `${res.content.slice(0, 50)}…` : res.content,
        });
      } else if (res.action === 'open_note') {
        setActiveView('markdown');
      }
      // opened_url/opened_file：后端已开浏览器/文件，无需前端动作
    } catch (err) {
      addToast({ type: 'error', title: '打开记忆失败', message: String(err) });
    }
  };

  return (
    <div className="rounded-xl border border-white/10 bg-white/5 overflow-hidden">
      <div className="flex items-center gap-1.5 px-3 py-2 border-b border-white/5 text-xs text-app-text-tertiary">
        <Search className="w-3.5 h-3.5" />
        记忆库命中 · {hits.length} 条
      </div>
      <div className="max-h-64 overflow-y-auto divide-y divide-white/5">
        {hits.map((hit) => (
          <button
            key={hit.id}
            onClick={() => void openHit(hit)}
            className="w-full flex items-start gap-2.5 px-3 py-2 text-left hover:bg-white/5 transition-colors cursor-pointer"
          >
            <div className="mt-0.5 shrink-0">
              <HitThumb hit={hit} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm text-zinc-200 line-clamp-1 break-all">
                {hit.title ?? hit.domain ?? '（无标题）'}
              </div>
              {hit.snippet && (
                <div className="text-xs text-app-text-tertiary line-clamp-2 break-all mt-0.5">
                  {hit.snippet.replace(/\s+/g, ' ')}
                </div>
              )}
              <div className="flex items-center gap-2 mt-0.5 text-[10px] text-app-text-tertiary/70">
                {hit.domain && <span className="truncate">{hit.domain}</span>}
                <span className="ml-auto shrink-0">
                  {(hit.created_at ?? hit.indexed_at).slice(0, 10)}
                </span>
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
