import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface QuickCardsMotion {
  phase: 'closed' | 'opening' | 'open' | 'closing';
  progress: number;
  target: 0 | 1;
  duration_ms: number;
  revision: number;
  edge: 'top' | 'bottom';
  source_width: number;
  source_height: number;
  source_icon_x: number;
  source_icon_y: number;
  width: number;
  height: number;
  scale_factor: number;
  caption: string;
  reduced_motion: boolean;
}

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
function fade(progress: number, start: number, end: number) {
  const amount = clamp((progress - start) / (end - start));
  return amount * amount * (3 - 2 * amount);
}

function viewportProgress(state: QuickCardsMotion, width: number, height: number) {
  const widthChange = state.width - state.source_width;
  if (Math.abs(widthChange) >= 1) return clamp((width - state.source_width) / widthChange);
  const heightChange = state.height - state.source_height;
  // The native path uses p for width and p² for height. A narrow work area can constrain width.
  if (Math.abs(heightChange) >= 1) return Math.sqrt(clamp((height - state.source_height) / heightChange));
  return state.progress;
}

function iconCoordinate(source: number, destination: number, extent: number, progress: number) {
  // Keep the 15px mark visible even while the toolbar's slot lies outside the clipped canvas.
  const margin = Math.min(8.5, extent / 2);
  const start = clamp(source, margin, extent - margin);
  const end = clamp(destination, margin, extent - margin);
  return start + (end - start) * progress;
}

/** ResizeObserver ties the single mark and both fades to the actual native client geometry. */
export function useQuickCardsMotion() {
  const shellRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const iconAnchorRef = useRef<HTMLSpanElement>(null);
  const [motion, setMotion] = useState<QuickCardsMotion | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let removeListener: (() => void) | undefined;
    let current: QuickCardsMotion | null = null;
    let preferenceQueue: Promise<void> = Promise.resolve();
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');

    const paint = (state: QuickCardsMotion, eventProgress?: number) => {
      const shell = shellRef.current;
      const canvas = canvasRef.current;
      const anchor = iconAnchorRef.current;
      if (!shell || !canvas || !anchor) return;
      const viewport = shell.getBoundingClientRect();
      const slot = anchor.getBoundingClientRect();
      const settled = state.reduced_motion || state.duration_ms <= 0 || state.phase === 'open' || state.phase === 'closed';
      const value = settled ? state.target : clamp(eventProgress ?? viewportProgress(state, viewport.width, viewport.height));
      const cards = fade(value, .45, .9);
      const caption = 1 - fade(value, 0, .25);
      const iconX = iconCoordinate(state.source_icon_x, slot.left + slot.width / 2 - viewport.left, viewport.width, value);
      const iconY = iconCoordinate(state.source_icon_y, slot.top + slot.height / 2 - viewport.top, viewport.height, value);
      shell.style.setProperty('--qc-icon-x', `${iconX}px`);
      shell.style.setProperty('--qc-icon-y', `${iconY}px`);
      shell.style.setProperty('--qc-cards-opacity', cards.toFixed(4));
      shell.style.setProperty('--qc-caption-opacity', caption.toFixed(4));
      shell.dataset.motionProgress = value.toFixed(4);
      shell.dataset.motionPhase = state.phase;
      shell.dataset.motionRevision = String(state.revision);
      const interactive = state.phase === 'open' && state.target === 1;
      canvas.inert = !interactive;
      canvas.setAttribute('aria-hidden', String(!interactive));
      canvas.style.pointerEvents = interactive ? 'auto' : 'none';
    };

    const apply = (state: QuickCardsMotion) => {
      if (disposed || (current && state.revision < current.revision)) return;
      // An initial read can resolve after the terminal event from the same motion.
      if (current?.revision === state.revision
        && (current.phase === 'open' || current.phase === 'closed')
        && (state.phase === 'opening' || state.phase === 'closing')) return;
      const firstReveal = (!current || current.phase === 'closed') && state.phase === 'opening';
      current = state;
      setMotion(state);
      const shell = shellRef.current;
      const canvas = canvasRef.current;
      if (shell && canvas) {
        // Set the final layout before measuring the real toolbar slot, including at a DPI change.
        canvas.style.width = `${state.width}px`;
        canvas.style.height = `${state.height}px`;
        shell.dataset.edge = state.edge;
        shell.dataset.iconOnly = String(state.source_width < 100);
        shell.style.setProperty('--qc-source-icon-x', `${state.source_icon_x}px`);
      }
      // On a first reveal, the hidden WebView can still report its previous bounds.
      // During a reversal retain the physically visible pose until Windows resizes it again.
      paint(state, firstReveal ? state.progress : undefined);
    };

    const observer = new ResizeObserver(() => {
      if (!disposed && current) paint(current);
    });
    if (shellRef.current) observer.observe(shellRef.current);

    const syncPreference = (reduced: boolean) => {
      const next = preferenceQueue.catch(() => undefined).then(async () => {
        if (disposed) return;
        await invoke('set_quick_cards_reduced_motion', { reduced });
      });
      preferenceQueue = next;
      return next;
    };
    const onPreference = (event: MediaQueryListEvent) => {
      void syncPreference(event.matches).catch((reason) => { if (!disposed) setError(String(reason)); });
    };
    preference.addEventListener('change', onPreference);

    void (async () => {
      const remove = await listen<QuickCardsMotion>('quick-cards:motion', (event) => apply(event.payload));
      if (disposed) { remove(); return; }
      removeListener = remove;
      // The first native reveal must already know whether movement is permitted.
      await syncPreference(preference.matches);
      if (disposed) return;
      apply(await invoke<QuickCardsMotion>('get_quick_cards_motion'));
      if (!disposed) await invoke('quick_cards_ready');
    })().catch((reason) => { if (!disposed) setError(String(reason)); });

    return () => {
      disposed = true;
      observer.disconnect();
      removeListener?.();
      preference.removeEventListener('change', onPreference);
    };
  }, []);

  return { shellRef, canvasRef, iconAnchorRef, motion, error };
}
