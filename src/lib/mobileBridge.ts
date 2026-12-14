// src/lib/mobileBridge.ts

type CapacitorPluginRegistry = {
  isNativePlatform?: () => boolean;
  Plugins?: {
    App?: {
      addListener?: (
        eventName: 'backButton',
        cb: (data: { canGoBack?: boolean }) => void
      ) => Promise<{ remove?: () => void }>;
      exitApp?: () => void;
    };
    Share?: {
      share?: (opts: { title?: string; url?: string; dialogTitle?: string }) => Promise<void>;
    };
  };
};

declare global {
  interface Window {
    Capacitor?: CapacitorPluginRegistry;
  }
}

export const isCapacitorNative = (): boolean =>
  typeof window !== 'undefined' && Boolean(window.Capacitor?.isNativePlatform?.());

/**
 * Registers Android hardware Back button handling when running inside a Capacitor
 * or Android WebView wrapper, letting open dialogs and drawers close cleanly before
 * stepping back through SPA history.
 */
export const initMobileHardwareBackBridge = (): void => {
  if (typeof window === 'undefined') return;
  const appPlugin = window.Capacitor?.Plugins?.App;
  if (!appPlugin?.addListener) return;

  appPlugin
    .addListener('backButton', ({ canGoBack }) => {
      const openDialog = document.querySelector('dialog[open]');
      const drawerEl = document.getElementById('sidebar-nav');
      const drawerVisible =
        drawerEl &&
        !drawerEl.classList.contains('-translate-x-full') &&
        window.innerWidth < 1024;

      if (openDialog || drawerVisible) {
        window.dispatchEvent(new CustomEvent('e-institute:hardware-back'));
        return;
      }

      if (canGoBack && window.history.length > 1) {
        window.history.back();
        return;
      }

      appPlugin.exitApp?.();
    })
    .catch(() => {
      // Safe no-op when Capacitor App plugin is not installed
    });
};

/**
 * Shares a text/URL payload on Android/iOS Web Share or Capacitor Share if available,
 * gracefully falling back to clipboard copy.
 */
export const shareTextOrCopy = async (title: string, text: string): Promise<'shared' | 'copied' | 'failed'> => {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return 'shared';
    } catch {
      // User dismissed native share sheet or share unavailable; fall back cleanly
    }
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return 'copied';
    } catch {
      return 'failed';
    }
  }
  return 'failed';
};
