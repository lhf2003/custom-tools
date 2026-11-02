import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ClipboardPaste,
  Copy,
  ExternalLink,
  Languages,
  Link2,
  Scissors,
  TextSelect,
} from 'lucide-react';
import { NativePopup } from './NativePopup';
import { MenuPanel } from './ActionMenu';
import { useAppStore } from '@/stores/appStore';
import { useToastStore } from '@/stores/toastStore';
import type { MenuItem } from '@/types';

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

interface GlobalContextMenuProps {
  /** 空白区域兜底项（窗口置顶/设置/关于），由壳组装传入 */
  fallbackItems: MenuItem[];
}

type EditableElement = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

/** 选区 API 仅对这些 input type 有效（selectionStart/setSelectionRange 可用） */
const SELECTABLE_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'password']);

/** 命中的可编辑元素：input/textarea（只读/禁用不算）或 contenteditable */
function resolveEditable(target: HTMLElement): EditableElement | null {
  const el = target.closest(
    'input, textarea, [contenteditable]:not([contenteditable="false"])',
  );
  if (!el) return null;
  if (el instanceof HTMLTextAreaElement) {
    return el.readOnly || el.disabled ? null : el;
  }
  if (el instanceof HTMLInputElement) {
    if (el.readOnly || el.disabled) return null;
    return SELECTABLE_INPUT_TYPES.has(el.type || 'text') ? el : null;
  }
  return el as HTMLElement;
}

/** 输入类元素的当前选区；contenteditable 走 window.getSelection */
function fieldSelection(el: EditableElement): { text: string; start: number; end: number } {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    return { text: el.value.slice(start, end), start, end };
  }
  return { text: window.getSelection()?.toString() ?? '', start: 0, end: 0 };
}

/**
 * 在可编辑元素中插入文本（替换指定选区）。
 * 优先 execCommand('insertText')：走真实输入管线，React 受控组件能收到 input 事件；
 * 兜底原生 value setter + input 事件（React 受控 input 的标准解）。
 */
function insertIntoEditable(
  el: EditableElement,
  text: string,
  range: { start: number; end: number },
): void {
  el.focus();
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.setSelectionRange(range.start, range.end);
  }
  if (document.execCommand('insertText', false, text)) return;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const proto =
      el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter) return;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    setter.call(el, el.value.slice(0, start) + text + el.value.slice(end));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    const caret = start + text.length;
    el.setSelectionRange(caret, caret);
  }
}

/**
 * 全局右键菜单：接管主窗口所有未被模块自处理的 contextmenu，
 * 按命中目标构建上下文项（可编辑 > 链接 > 选中文本 > 空白兜底）。
 * 笔记树/插件导航/密码分类等自有菜单已 preventDefault，这里经 defaultPrevented 跳过。
 */
export function GlobalContextMenu({ fallbackItems }: GlobalContextMenuProps) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const { addToast } = useToastStore();

  const close = useCallback(() => setMenu(null), []);

  const copyText = useCallback(
    (text: string) => {
      navigator.clipboard.writeText(text).catch((err: unknown) => {
        addToast({ type: 'error', title: '复制失败', message: String(err) });
      });
    },
    [addToast],
  );

  const buildItems = useCallback(
    (target: HTMLElement): MenuItem[] => {
      // 1. 可编辑元素：剪切/复制/粘贴/全选
      const editable = resolveEditable(target);
      if (editable) {
        const sel = fieldSelection(editable);
        const isPassword = editable instanceof HTMLInputElement && editable.type === 'password';
        const hasSelection = sel.text.length > 0;
        return [
          {
            id: 'cut',
            label: '剪切',
            icon: Scissors,
            shortcut: 'Ctrl+X',
            disabled: !hasSelection || isPassword,
            onClick: () => {
              navigator.clipboard
                .writeText(sel.text)
                .then(() => insertIntoEditable(editable, '', sel))
                .catch((err: unknown) => {
                  addToast({ type: 'error', title: '剪切失败', message: String(err) });
                });
            },
          },
          {
            id: 'copy',
            label: '复制',
            icon: Copy,
            shortcut: 'Ctrl+C',
            disabled: !hasSelection || isPassword,
            onClick: () => copyText(sel.text),
          },
          {
            id: 'paste',
            label: '粘贴',
            icon: ClipboardPaste,
            shortcut: 'Ctrl+V',
            onClick: () => {
              // WebView2 中 navigator.clipboard.readText 受权限约束不可靠，走后端读
              invoke<string | null>('read_clipboard_text')
                .then((text) => {
                  if (!text) {
                    addToast({ type: 'info', title: '剪贴板为空' });
                    return;
                  }
                  insertIntoEditable(editable, text, sel);
                })
                .catch((err: unknown) => {
                  addToast({ type: 'error', title: '粘贴失败', message: String(err) });
                });
            },
          },
          {
            id: 'select-all',
            label: '全选',
            icon: TextSelect,
            shortcut: 'Ctrl+A',
            separator: true,
            onClick: () => {
              editable.focus();
              if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
                editable.select();
              } else {
                document.execCommand('selectAll');
              }
            },
          },
        ];
      }

      // 2. 链接：在浏览器打开/复制链接
      const anchor = target.closest('a');
      const href = anchor?.getAttribute('href') ?? '';
      if (anchor && /^https?:\/\//.test(href)) {
        return [
          {
            id: 'open-link',
            label: '在浏览器打开',
            icon: ExternalLink,
            onClick: () => {
              invoke('open_external_url', { url: href }).catch((err: unknown) => {
                addToast({ type: 'error', title: '打开链接失败', message: String(err) });
              });
            },
          },
          {
            id: 'copy-link',
            label: '复制链接',
            icon: Link2,
            onClick: () => copyText(href),
          },
        ];
      }

      // 3. 页面选中文本：复制/翻译所选
      const selection = window.getSelection()?.toString() ?? '';
      if (selection) {
        return [
          {
            id: 'copy',
            label: '复制',
            icon: Copy,
            shortcut: 'Ctrl+C',
            onClick: () => copyText(selection),
          },
          {
            id: 'translate-selection',
            label: '翻译所选',
            icon: Languages,
            onClick: () => useAppStore.getState().openPluginView('translate', selection),
          },
        ];
      }

      // 4. 空白区域：壳传入的通用项（窗口置顶/设置/关于）
      return fallbackItems;
    },
    [fallbackItems, addToast, copyText],
  );

  // 全局接管 contextmenu：模块自有菜单已 preventDefault 的不重复接管
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      e.preventDefault();
      setMenu({ x: e.clientX, y: e.clientY, items: buildItems(target) });
    };
    window.addEventListener('contextmenu', handleContextMenu);
    return () => window.removeEventListener('contextmenu', handleContextMenu);
  }, [buildItems]);

  if (!menu) return null;

  return (
    <NativePopup point={menu} width={240} onClose={close}>
      <MenuPanel
        items={menu.items}
        onItemClick={(item) => {
          item.onClick();
          close();
        }}
      />
    </NativePopup>
  );
}
