// 展示组件：Text / Image / Icon / Video / AudioPlayer

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Star, Heart, Check, X, Info, AlertTriangle, AlertCircle, Calendar, Clock,
  User, Users, Home, Search, Settings, Folder, File, Download, Upload,
  Pencil, Trash2, Plus, ArrowRight, BarChart3, List, Mail, Phone, Lock,
  Unlock, Eye, Globe, MapPin, RefreshCw, Send, Copy, HelpCircle,
  type LucideIcon,
} from 'lucide-react';
import { MdLink } from '../../mdAtoms';
import { toDisplayString } from '../functions';
import { useA2ui } from '../render';
import type { A2uiComponentDef } from '../types';
import { resolveA2uiUrl } from './url';

export const DISPLAY_TYPES = new Set(['Text', 'Image', 'Icon', 'Video', 'AudioPlayer']);

// 字级遵守 18px Ceiling 与 12/14/16/18 阶梯（DESIGN.md），层级靠字重与灰阶下探
const TEXT_VARIANTS: Record<string, string> = {
  h1: 'text-lg font-semibold text-zinc-100',
  h2: 'text-base font-semibold text-zinc-100',
  h3: 'text-sm font-semibold text-zinc-200',
  h4: 'text-sm font-medium text-zinc-200',
  h5: 'text-xs font-semibold text-zinc-300',
  body: 'text-sm text-zinc-300',
  caption: 'text-xs text-app-text-tertiary',
};

const ICONS: Record<string, LucideIcon> = {
  star: Star, heart: Heart, check: Check, x: X, close: X, info: Info,
  warning: AlertTriangle, error: AlertCircle, calendar: Calendar, clock: Clock,
  user: User, users: Users, home: Home, search: Search, settings: Settings,
  folder: Folder, file: File, download: Download, upload: Upload, edit: Pencil,
  delete: Trash2, trash: Trash2, add: Plus, plus: Plus, arrowRight: ArrowRight,
  chart: BarChart3, list: List, mail: Mail, phone: Phone, lock: Lock,
  unlock: Unlock, eye: Eye, globe: Globe, mapPin: MapPin, refresh: RefreshCw,
  send: Send, copy: Copy,
};

function Text({ def }: { def: A2uiComponentDef }) {
  const { resolve } = useA2ui();
  const text = toDisplayString(resolve(def.text));
  const variant = typeof def.variant === 'string' ? def.variant : 'body';
  // markdown 子集（对齐官方 v0.9.1 行为）：加粗/斜体/删除线/行内代码/链接；
  // 结构元素（标题/列表/图片）不在子集内——有专门组件，unwrapDisallowed 保证行内渲染
  return (
    <div className={TEXT_VARIANTS[variant] ?? TEXT_VARIANTS.body}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        allowedElements={['strong', 'em', 'del', 'code', 'a']}
        unwrapDisallowed
        components={{
          a: MdLink,
          code: ({ children }) => (
            <code className="bg-white/10 rounded px-1 py-0.5 text-[0.85em]">{children}</code>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function Image({ def }: { def: A2uiComponentDef }) {
  const { resolve } = useA2ui();
  const raw = toDisplayString(resolve(def.url));
  if (!raw) return null;
  const url = resolveA2uiUrl(raw);
  if (!url) {
    return <BlockedUrl />;
  }
  const fit = typeof def.fit === 'string' ? def.fit : 'cover';
  return (
    <img
      src={url}
      alt={toDisplayString(resolve(def.description))}
      className="rounded-lg max-w-full max-h-48"
      style={{ objectFit: fit as React.CSSProperties['objectFit'] }}
    />
  );
}

function Icon({ def }: { def: A2uiComponentDef }) {
  const name = typeof def.name === 'string' ? def.name : '';
  const IconCmp = ICONS[name] ?? HelpCircle;
  return <IconCmp className="w-4 h-4 text-zinc-400 shrink-0" />;
}

function Video({ def }: { def: A2uiComponentDef }) {
  const { resolve } = useA2ui();
  const raw = toDisplayString(resolve(def.url));
  if (!raw) return null;
  const url = resolveA2uiUrl(raw);
  if (!url) {
    return <BlockedUrl />;
  }
  return <video src={url} controls className="w-full rounded-lg max-h-56">
      <track kind="captions" src="" srcLang="en" label="无字幕" default />
    </video>;
}

function AudioPlayer({ def }: { def: A2uiComponentDef }) {
  const { resolve } = useA2ui();
  const raw = toDisplayString(resolve(def.url));
  if (!raw) return null;
  const url = resolveA2uiUrl(raw);
  if (!url) {
    return <BlockedUrl />;
  }
  return <audio src={url} controls className="w-full h-8">
      <track kind="captions" src="" srcLang="en" label="无字幕" default />
    </audio>;
}

function BlockedUrl() {
  return (
    <div className="text-xs text-app-text-tertiary bg-white/5 border border-white/10 rounded-lg px-3 py-2">
      资源被安全策略拦截
    </div>
  );
}

export function DisplayComponent({ def }: { def: A2uiComponentDef }) {
  switch (def.component) {
    case 'Text':
      return <Text def={def} />;
    case 'Image':
      return <Image def={def} />;
    case 'Icon':
      return <Icon def={def} />;
    case 'Video':
      return <Video def={def} />;
    case 'AudioPlayer':
      return <AudioPlayer def={def} />;
    default:
      return null;
  }
}
