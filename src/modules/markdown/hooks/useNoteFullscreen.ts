import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useToastStore } from '@/stores/toastStore';

interface FullscreenSession {
  disposed: boolean;
  fullscreen: boolean;
  pending: boolean;
  operation: Promise<void>;
}

export function useNoteFullscreen() {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isChangingFullscreen, setIsChangingFullscreen] = useState(false);
  const sessionRef = useRef<FullscreenSession | null>(null);

  const changeFullscreen = useCallback((fullscreen: boolean) => {
    const session = sessionRef.current;
    if (!session || session.disposed || session.pending) return;
    session.pending = true;
    setIsChangingFullscreen(true);
    session.operation = (async () => {
      try {
        await getCurrentWindow().setFullscreen(fullscreen);
        session.fullscreen = fullscreen;
        if (!session.disposed) setIsFullscreen(fullscreen);
      } catch (error) {
        useToastStore.getState().addToast({
          type: 'error',
          title: fullscreen ? '进入全屏失败' : '退出全屏失败',
          message: String(error),
        });
      } finally {
        session.pending = false;
        if (!session.disposed) setIsChangingFullscreen(false);
      }
    })();
  }, []);

  useLayoutEffect(() => {
    const session: FullscreenSession = {
      disposed: false, fullscreen: false, pending: false, operation: Promise.resolve(),
    };
    sessionRef.current = session;

    // The shell dispatches this after menus, dialogs and editor search handle Escape.
    const handleEscape = (event: Event) => {
      if (!session.fullscreen && !session.pending) return;
      event.preventDefault();
      if (session.pending) {
        void session.operation.then(() => {
          if (!session.disposed && session.fullscreen) changeFullscreen(false);
        });
      } else {
        changeFullscreen(false);
      }
    };
    window.addEventListener('app:escape', handleEscape);
    return () => {
      session.disposed = true;
      window.removeEventListener('app:escape', handleEscape);
      const exitFullscreen = async () => {
        if (session.fullscreen) await getCurrentWindow().setFullscreen(false);
      };
      // Start exiting before the next view resizes the window. An in-flight
      // entry must finish first, otherwise its late response could re-enter.
      const exit = session.pending ? session.operation.then(exitFullscreen) : exitFullscreen();
      void exit.catch((error: unknown) => {
        useToastStore.getState().addToast({ type: 'error', title: '退出全屏失败', message: String(error) });
      });
    };
  }, [changeFullscreen]);

  const toggleFullscreen = useCallback(() => {
    changeFullscreen(!sessionRef.current?.fullscreen);
  }, [changeFullscreen]);

  return { isFullscreen, isChangingFullscreen, toggleFullscreen };
}
