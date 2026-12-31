import { useCallback, useEffect, useState } from 'react';
import type { TelegramWebApp } from '../types';

export type HapticKind = 'light' | 'medium' | 'success' | 'error';

interface UseTelegramMiniAppOptions {
  canGoBack: boolean;
  onBack: () => void;
}

export function useTelegramMiniApp({ canGoBack, onBack }: UseTelegramMiniAppOptions) {
  const [tgWebApp, setTgWebApp] = useState<TelegramWebApp | null>(null);
  const [isMiniApp, setIsMiniApp] = useState(false);
  const [platform, setPlatform] = useState<string>('web');

  useEffect(() => {
    const wa = window.Telegram?.WebApp || null;
    if (!wa) return;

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
      } catch {
        // Ignore older Telegram WebApp client errors
      }
    }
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
    shareUrl,
  };
}
