import { useCallback, useEffect, useState } from 'react';
import type { TelegramWebApp } from '../types';

export type HapticKind = 'light' | 'medium' | 'success' | 'error';

interface UseTelegramMiniAppOptions {
  canGoBack: boolean;
  onBack: () => void;
}

function syncMiniAppViewportVars(wa: TelegramWebApp) {
  const root = document.documentElement;
  if (typeof wa.viewportStableHeight === 'number' && wa.viewportStableHeight > 0) {
    root.style.setProperty('--tg-viewport-stable-height', `${wa.viewportStableHeight}px`);
  }
  if (wa.safeAreaInset) {
    if (typeof wa.safeAreaInset.top === 'number') {
      root.style.setProperty('--tg-safe-area-inset-top', `${wa.safeAreaInset.top}px`);
    }
    if (typeof wa.safeAreaInset.bottom === 'number') {
      root.style.setProperty('--tg-safe-area-inset-bottom', `${wa.safeAreaInset.bottom}px`);
    }
  }
  if (wa.contentSafeAreaInset) {
    if (typeof wa.contentSafeAreaInset.top === 'number') {
      root.style.setProperty('--tg-content-safe-area-inset-top', `${wa.contentSafeAreaInset.top}px`);
    }
    if (typeof wa.contentSafeAreaInset.bottom === 'number') {
      root.style.setProperty('--tg-content-safe-area-inset-bottom', `${wa.contentSafeAreaInset.bottom}px`);
    }
  }
}

export function useTelegramMiniApp({ canGoBack, onBack }: UseTelegramMiniAppOptions) {
  const [tgWebApp, setTgWebApp] = useState<TelegramWebApp | null>(null);
  const [isMiniApp, setIsMiniApp] = useState(false);
  const [platform, setPlatform] = useState<string>('web');

  useEffect(() => {
    let cancelled = false;
    let pollTimer: number | null = null;
    let boundWa: TelegramWebApp | null = null;

    const handleViewportChange = () => {
      if (boundWa) syncMiniAppViewportVars(boundWa);
    };

    const attach = (wa: TelegramWebApp) => {
      if (cancelled || boundWa === wa) return;
      boundWa = wa;

      const detectedMiniApp = Boolean(
        (wa.initData && wa.initData.length > 0) ||
          (wa.platform && wa.platform !== 'unknown')
      );

      setTgWebApp(wa);
      setIsMiniApp(detectedMiniApp);
      if (wa.platform && wa.platform !== 'unknown') {
        setPlatform(wa.platform);
      }

      if (detectedMiniApp) {
        try {
          wa.ready?.();
          wa.expand?.();
          wa.setHeaderColor?.('#F4EBD8');
          wa.setBackgroundColor?.('#F4EBD8');
          wa.setBottomBarColor?.('#F4EBD8');
          wa.disableVerticalSwipes?.();
          syncMiniAppViewportVars(wa);
          wa.onEvent?.('viewportChanged', handleViewportChange);
          wa.onEvent?.('safeAreaChanged', handleViewportChange);
          wa.onEvent?.('contentSafeAreaChanged', handleViewportChange);
        } catch {
          // Ignore older Telegram WebApp client errors
        }
      }
    };

    const immediate = window.Telegram?.WebApp;
    if (immediate) {
      attach(immediate);
    } else {
      // Wait briefly for deferred telegram-web-app.js script
      let attempts = 0;
      pollTimer = window.setInterval(() => {
        attempts += 1;
        const late = window.Telegram?.WebApp;
        if (late) {
          attach(late);
          if (pollTimer !== null) window.clearInterval(pollTimer);
          pollTimer = null;
        } else if (attempts >= 20) {
          if (pollTimer !== null) window.clearInterval(pollTimer);
          pollTimer = null;
        }
      }, 150);
    }

    return () => {
      cancelled = true;
      if (pollTimer !== null) window.clearInterval(pollTimer);
      if (boundWa) {
        try {
          boundWa.offEvent?.('viewportChanged', handleViewportChange);
          boundWa.offEvent?.('safeAreaChanged', handleViewportChange);
          boundWa.offEvent?.('contentSafeAreaChanged', handleViewportChange);
        } catch {
          // ignore
        }
      }
    };
  }, []);

  // Sync Telegram native BackButton with active view / palette state
  useEffect(() => {
    if (!isMiniApp || !tgWebApp?.BackButton) return;
    const btn = tgWebApp.BackButton;

    if (canGoBack) {
      btn.show?.();
    } else {
      btn.hide?.();
    }

    const handleBack = () => {
      onBack();
    };

    btn.onClick?.(handleBack);
    return () => {
      btn.offClick?.(handleBack);
    };
  }, [isMiniApp, tgWebApp, canGoBack, onBack]);

  const haptic = useCallback(
    (kind: HapticKind = 'light') => {
      const hf = tgWebApp?.HapticFeedback;
      if (!hf) return;
      try {
        if (kind === 'success') hf.notificationOccurred?.('success');
        else if (kind === 'error') hf.notificationOccurred?.('error');
        else if (kind === 'medium') hf.impactOccurred?.('medium');
        else hf.impactOccurred?.('light');
      } catch {
        // Ignore unsupported haptic calls
      }
    },
    [tgWebApp]
  );

  const openBotLink = useCallback(
    (url: string): boolean => {
      if (!url || !/^https:\/\/t\.me\//i.test(url)) return false;
      if (isMiniApp && tgWebApp?.openTelegramLink) {
        try {
          tgWebApp.openTelegramLink(url);
          return true;
        } catch {
          // Fall through to anchor navigation
        }
      }
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return true;
    },
    [isMiniApp, tgWebApp]
  );

  const shareUrl = useCallback(
    async (url: string, text: string): Promise<'telegram' | 'webshare' | 'clipboard' | 'failed'> => {
      if (!url) return 'failed';
      const shareHref = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;

      if (isMiniApp && tgWebApp?.openTelegramLink) {
        try {
          tgWebApp.openTelegramLink(shareHref);
          return 'telegram';
        } catch {
          // Fall through to Web Share / clipboard
        }
      }

      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share({ title: 'NEXUS VPN', text, url });
          return 'webshare';
        } catch {
          // User cancelled or blocked in iframe -> fallback to clipboard
        }
      }

      try {
        await navigator.clipboard.writeText(url);
        return 'clipboard';
      } catch {
        return 'failed';
      }
    },
    [isMiniApp, tgWebApp]
  );

  return {
    tgWebApp,
    isMiniApp,
    platform,
    initData: tgWebApp?.initData || '',
    tgWebUser: tgWebApp?.initDataUnsafe?.user || null,
    haptic,
    openBotLink,
    shareUrl,
  };
}
