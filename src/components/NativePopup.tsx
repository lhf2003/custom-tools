import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { useToastStore } from '@/stores/toastStore';
import popupStyles from '@/index.css?inline';

interface NativePopupProps {
  children: ReactNode;
  onClose: () => void;
  anchorRef?: RefObject<HTMLElement | null>;
  point?: { x: number; y: number };
  align?: 'left' | 'right';
  width?: number;
  label?: string;
  /** Rich controls own their Arrow keys; ordinary menus use roving focus. */
  keyboard?: 'menu' | 'custom';
}

/** Navigate a pointer menu from the owner's keyboard without focusing its WebView. */
function bindOwnerMenuKeys(root: HTMLElement, dismiss: () => void) {
  const items = () => Array.from(root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    .filter(button => button.getClientRects().length);
  let active: HTMLButtonElement | undefined;
  const select = (button: HTMLButtonElement | undefined) => {
    active?.removeAttribute('data-menu-active');
    active = button;
    if (button) {
      button.dataset.menuActive = '';
      button.scrollIntoView({ block: 'nearest' });
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (event.ctrlKey || event.altKey || event.metaKey) {
      dismiss();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    const buttons = items();
    const index = active ? buttons.indexOf(active) : -1;
    if (event.key === 'Escape') dismiss();
    else if (event.key === 'Enter' || event.key === ' ') active?.click();
    else if (buttons.length) {
      switch (event.key) {
        case 'Home': select(buttons[0]); break;
        case 'End': select(buttons[buttons.length - 1]); break;
        case 'ArrowUp': select(buttons[(index - 1 + buttons.length) % buttons.length]); break;
        case 'ArrowDown': select(buttons[(index + 1) % buttons.length]); break;
        case 'Tab': select(buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]); break;
      }
    }
  };
  // Keep the editor selection and keyboard focus intact on pointer activation.
  const preventFocus = (event: MouseEvent) => event.preventDefault();
  const onHover = (event: PointerEvent) => {
    const hovered = (event.target as Element).closest<HTMLButtonElement>('button:not(:disabled)');
    if (hovered && active !== hovered) select(hovered);
  };
  select(items()[0]);
  window.addEventListener('keydown', onKey, true);
  root.addEventListener('mousedown', preventFocus);
  root.addEventListener('pointerover', onHover);
  return () => {
    window.removeEventListener('keydown', onKey, true);
    root.removeEventListener('mousedown', preventFocus);
    root.removeEventListener('pointerover', onHover);
  };
}

/** A live React portal into an owned native Acrylic window, never a DOM blur substitute.
 * No app data, functions or credentials are serialized into another renderer.
 * about:blank inherits the opener origin; Tauri supplies the related WebView2 environment.
 */
export function NativePopup({ children, onClose, anchorRef, point, align = 'left', width = 240, label = '菜单', keyboard = 'menu' }: NativePopupProps) {
  const [mount, setMount] = useState<HTMLDivElement | null>(null);
  const latest = useRef({ onClose, anchorRef, point, align, width, keyboard });
  latest.current = { onClose, anchorRef, point, align, width, keyboard };

  useEffect(() => {
    const keepOwnerFocus = !!latest.current.point && latest.current.keyboard === 'menu';
    const id = `native-popup-${keepOwnerFocus ? 'context-' : ''}${crypto.randomUUID()}`;
    let disposed = false;
    let outside = false;
    let opened = false;
    let activating = false;
    let suppressTriggerClick = false;
    let child: Window | null = null;
    let unlisten: (() => void) | undefined;
    let stopObservers: (() => void) | undefined;
    let releaseOwnerKeys: (() => void) | undefined;
    const previousFocus = document.activeElement as HTMLElement | null;
    const anchor = latest.current.anchorRef?.current;
    const close = (external: boolean) => {
      outside ||= external;
      latest.current.onClose();
    };
    // One transient popup per owner. Close existing content before opening another.
    window.dispatchEvent(new CustomEvent('native-popup:opening', { detail: id }));
    const replace = () => close(true);
    // Native blur arrives before the trigger's click. Consume that same click so
    // an already-dismissed popup does not immediately reopen on its own trigger.
    const onAnchorClick = (event: MouseEvent) => {
      anchor?.removeEventListener('click', onAnchorClick, true);
      suppressTriggerClick = false;
      event.preventDefault(); event.stopPropagation(); close(true);
    };
    anchor?.addEventListener('click', onAnchorClick, true);
    window.addEventListener('native-popup:opening', replace);
    const onOwnerDown = (event: MouseEvent) => {
      if (latest.current.anchorRef?.current?.contains(event.target as Node)) return;
      close(true);
    };
    const onOwnerScroll = () => close(true);
    const onOwnerBlur = () => { if (keepOwnerFocus || (!opened && !activating)) close(true); };
    const onPageHide = () => { void invoke('native_popup_close', { id, restoreFocus: false }); };
    document.addEventListener('mousedown', onOwnerDown);
    window.addEventListener('scroll', onOwnerScroll, true);
    window.addEventListener('resize', onOwnerScroll);
    window.addEventListener('blur', onOwnerBlur);
    window.addEventListener('pagehide', onPageHide);

    const start = async () => {
      unlisten = await getCurrentWebviewWindow().listen<{ id: string; pointer: { x: number; y: number } | null }>('native-popup:closed', ({ payload }) => {
        if (payload.id !== id || disposed) return;
        const bounds = anchor?.getBoundingClientRect();
        const at = payload.pointer;
        suppressTriggerClick = !!(bounds && at && at.x >= bounds.left && at.x <= bounds.right && at.y >= bounds.top && at.y <= bounds.bottom);
        close(true);
      });
      if (disposed) { unlisten(); return; }
      child = window.open(`about:blank#${id}`, id, 'popup,width=240,height=200');
      if (!child) throw new Error('无法创建原生菜单窗口');
      await invoke('native_popup_wait', { id });
      if (disposed) {
        await invoke('native_popup_close', { id, restoreFocus: false });
        return;
      }
      const popup = child;
      // WebView2 completes NewWindowRequested asynchronously. Do not mount into
      // the provisional document that may be replaced when its deferral completes.
      const deadline = performance.now() + 3000;
      while (popup.location.hash !== `#${id}` || popup.document.readyState !== 'complete') {
        if (disposed) return;
        if (popup.closed || performance.now() > deadline) throw new Error('菜单文档初始化失败');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      const doc = popup.document;
      doc.title = label;
      // The same compiled design system in every owner, including windows which
      // otherwise use plain CSS. Never copy scripts or the owner's document body.
      const syncTheme = () => {
        doc.documentElement.className = document.documentElement.className;
        doc.documentElement.style.cssText = document.documentElement.style.cssText;
        for (const attr of Array.from(document.documentElement.attributes)) {
          if (attr.name.startsWith('data-') || attr.name === 'lang') doc.documentElement.setAttribute(attr.name, attr.value);
        }
        doc.documentElement.dataset.nativePopup = id;
      };
      syncTheme();
      const base = doc.createElement('base');
      base.href = document.baseURI;
      doc.head.appendChild(base);
      const design = doc.createElement('style');
      design.textContent = popupStyles;
      doc.head.appendChild(design);
      if (disposed) return;
      const style = doc.createElement('style');
      style.textContent = `html[data-native-popup],html[data-native-popup] body{margin:0!important;padding:0!important;background:transparent!important;width:100%;height:100%;overflow:hidden;color:var(--app-text-primary)}
        #native-popup-root{box-sizing:border-box;width:100%;max-height:100vh;overflow:auto;border:1px solid var(--app-border-default);border-radius:4px;background:transparent;}
        #native-popup-root:focus-visible{outline:2px solid var(--app-brand-primary);outline-offset:-2px}
        #native-popup-root [data-menu-active]{background:var(--app-bg-hover);outline:1px solid var(--app-brand-primary);outline-offset:-1px}
        #native-popup-root *{animation:none!important;transition-duration:0s!important}`;
      doc.head.appendChild(style);
      const root = doc.createElement('div');
      root.id = 'native-popup-root';
      root.tabIndex = -1;
      root.setAttribute('aria-label', label);
      root.style.width = `${latest.current.width}px`;
      doc.body.appendChild(root);

      let frame = 0;
      let pending = false;
      let dirty = false;
      const layout = async () => {
        if (disposed || !root.childNodes.length) return;
        if (pending) { dirty = true; return; }
        pending = true;
        try {
          const { anchorRef: anchor, point: at, align: edge, width: desiredWidth } = latest.current;
          const rect = anchor?.current?.getBoundingClientRect();
          const x = at?.x ?? (edge === 'right' ? rect?.right : rect?.left) ?? 0;
          const y = at?.y ?? (rect ? rect.bottom + 4 : 0);
          const size = await invoke<{ width: number; height: number }>('native_popup_layout', {
            id, layout: { x, y, top: at?.y ?? (rect ? rect.top - 4 : y), width: desiredWidth, height: root.scrollHeight + 2, right_aligned: !at && edge === 'right' },
          });
          if (disposed) return;
          root.style.width = `${size.width}px`;
          if (!opened) {
            activating = true;
            await invoke('native_popup_show', { id });
            if (disposed) return;
            opened = true;
            activating = false;
            if (keepOwnerFocus) {
              releaseOwnerKeys = bindOwnerMenuKeys(root, () => close(false));
              return;
            }
            const focus = root.querySelector<HTMLElement>('[data-popup-autofocus],input:not([disabled]),[role="listbox"][tabindex],button:not([disabled]),[tabindex="0"]');
            (focus ?? root).focus({ preventScroll: true });
          }
        } finally {
          pending = false;
          if (dirty && !disposed) { dirty = false; schedule(); }
        }
      };
      const fail = (error: unknown) => {
        if (disposed) return;
        useToastStore.getState().addToast({ type: 'error', title: '原生菜单打开失败', message: String(error) });
        close(false);
      };
      const schedule = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => { void layout().catch(fail); });
      };
      const observer = new MutationObserver(schedule);
      observer.observe(root, { childList: true, subtree: true, characterData: true });
      const resize = new ResizeObserver(schedule);
      resize.observe(root);
      const theme = new MutationObserver(syncTheme);
      theme.observe(document.documentElement, { attributes: true });
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault(); e.stopPropagation(); close(false); return;
        }
        if (e.defaultPrevented || e.isComposing) return;
        const nodes = Array.from(root.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),[tabindex="0"]')).filter((el) => el.getClientRects().length > 0);
        const index = nodes.indexOf(doc.activeElement as HTMLElement);
        if (e.key === 'Tab') {
          e.preventDefault();
          nodes[(index + (e.shiftKey ? -1 : 1) + nodes.length) % nodes.length]?.focus();
        } else if (latest.current.keyboard === 'menu' && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
          e.preventDefault();
          const next = e.key === 'Home' ? 0 : e.key === 'End' ? nodes.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + nodes.length) % nodes.length;
          nodes[next]?.focus();
        }
      };
      // Bubble phase lets rich React controls consume their own navigation first.
      doc.addEventListener('keydown', onKey);
      const preventContext = (e: MouseEvent) => e.preventDefault();
      doc.addEventListener('contextmenu', preventContext);
      stopObservers = () => {
        cancelAnimationFrame(frame); observer.disconnect(); resize.disconnect(); theme.disconnect();
        doc.removeEventListener('keydown', onKey); doc.removeEventListener('contextmenu', preventContext);
      };
      setMount(root);
    };
    void start().catch((error: unknown) => {
      if (disposed) return;
      useToastStore.getState().addToast({ type: 'error', title: '原生菜单打开失败', message: String(error) });
      close(false);
    });
    return () => {
      disposed = true;
      releaseOwnerKeys?.(); stopObservers?.(); unlisten?.();
      window.removeEventListener('native-popup:opening', replace);
      document.removeEventListener('mousedown', onOwnerDown);
      window.removeEventListener('scroll', onOwnerScroll, true);
      window.removeEventListener('resize', onOwnerScroll);
      window.removeEventListener('blur', onOwnerBlur);
      window.removeEventListener('pagehide', onPageHide);
      if (suppressTriggerClick) setTimeout(() => anchor?.removeEventListener('click', onAnchorClick, true), 1000);
      else anchor?.removeEventListener('click', onAnchorClick, true);
      void invoke('native_popup_close', { id, restoreFocus: opened && !outside }).finally(() => {
        if (opened && !outside && !keepOwnerFocus && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
      }).catch(console.error);
    };
    // Props and callbacks remain live without destroying/recreating an OS window on each keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return mount ? createPortal(children, mount) : null;
}
