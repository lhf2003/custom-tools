import { useEffect } from 'react';
import { ThemeController, THEME_MODE_CACHE_KEY, PANEL_ALPHA_CACHE_KEY } from '@/components/ThemeController';
import { useSettingsStore, type AppSettings } from '@/stores/settingsStore';
import { useNativeQuery } from '@/hooks/useNativeQuery';

/** The independent webview shares the saved appearance and live updates with the launcher. */
export function WindowAppearanceController({ refreshEvents = '' }: { refreshEvents?: string }) {
  const appearance = useNativeQuery<Pick<AppSettings, 'theme' | 'panel_alpha'>>(
    'get_settings', {}, `appearance:changed ${refreshEvents}`,
  );

  useEffect(() => {
    if (!appearance.data) return;
    const { theme, panel_alpha } = appearance.data;
    useSettingsStore.setState({ theme, panel_alpha, isLoading: false });
  }, [appearance.data]);

  useEffect(() => {
    // Keep the controller's system-theme subscription in sync with the bootstrap's DOM state.
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_MODE_CACHE_KEY) {
        useSettingsStore.setState({ theme: event.newValue || 'system' });
      } else if (event.key === PANEL_ALPHA_CACHE_KEY && event.newValue !== null) {
        const alpha = Number(event.newValue);
        if (alpha >= 0.4 && alpha <= 1) useSettingsStore.setState({ panel_alpha: alpha });
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return <ThemeController />;
}
