import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  KeyRound,
  LogOut,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { PublicTunnelStatus, TelegramSessionUser, TelegramStatus } from '../types';

interface RefreshAuthMenuProps {
  loadingData: boolean;
  telegramStatus: TelegramStatus | null;
  telegramUser: TelegramSessionUser | null;
  tunnelStatus?: PublicTunnelStatus | null;
  tunnelBusy?: boolean;
  onRefresh: () => Promise<void> | void;
  onRestartTunnel?: (provider?: 'localtunnel' | 'localhost.run') => Promise<void>;
  onTelegramLogin: (user: TelegramSessionUser) => void;
  onTelegramLogout: () => void;
  onOpenTelegramTab: () => void;
  onOpenBotLink?: (url: string) => boolean;
  onHaptic?: (kind?: 'light' | 'medium' | 'success' | 'error') => void;
}

interface PendingRequest {
  nonce: string;
  deepLink: string | null;
  botUsername: string | null;
  expiresAt: number;
  pollingActive: boolean;
  tokenError: string | null;
  tokenHint: string | null;
  lastErrorCode: number | null;
}

export const RefreshAuthMenu: React.FC<RefreshAuthMenuProps> = ({
  loadingData,
  telegramStatus,
  telegramUser,
  tunnelStatus = null,
  tunnelBusy = false,
  onRefresh,
  onRestartTunnel,
  onTelegramLogin,
  onTelegramLogout,
  onOpenTelegramTab,
  onOpenBotLink,
  onHaptic,
}) => {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingRequest | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const startDeepLinkAuth = async () => {
    setBusy(true);
    setFeedback(null);
    stopPolling();
    try {
      const req = await apiFetch<PendingRequest>(
        '/api/auth/telegram/request',
        { method: 'POST' },
        false
      );
      setPending(req);
      if (req.deepLink) {
        if (onOpenBotLink) {
          onOpenBotLink(req.deepLink);
        }
        setFeedback({
          type: 'info',
          text: req.pollingActive
            ? `Откройте @${req.botUsername || 'бота'} и нажмите «Подтвердить вход».`
            : 'Ссылка создана, но бот сейчас остановлен — проверьте токен в Settings > Secrets.',
        });
      } else {
        setFeedback({
          type: 'err',
          text: 'Бот не настроен (укажите TELEGRAM_BOT_TOKEN и TELEGRAM_BOT_USERNAME в Secrets).',
        });
      }

      if (req.nonce) {
        pollTimerRef.current = window.setInterval(async () => {
          try {
            const poll = await apiFetch<{
              status: 'pending' | 'approved' | 'rejected' | 'expired';
              user?: TelegramSessionUser;
            }>(`/api/auth/telegram/poll/${encodeURIComponent(req.nonce)}`, {}, false);
            if (poll.status === 'approved' && poll.user) {
              stopPolling();
              setPending(null);
              onTelegramLogin(poll.user);
              onHaptic?.('success');
              setFeedback({ type: 'ok', text: `Вход выполнен: ${poll.user.displayName}` });
            } else if (poll.status === 'rejected') {
              stopPolling();
              setPending(null);
              onHaptic?.('error');
              setFeedback({ type: 'err', text: 'Запрос входа отклонён в Telegram.' });
            } else if (poll.status === 'expired') {
              stopPolling();
              setPending(null);
              setFeedback({ type: 'err', text: 'Срок ссылки для входа истёк. Попробуйте снова.' });
            }
          } catch {
            // Keep polling quietly on transient hiccups
          }
        }, 2000);
      }
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Не удалось создать ссылку входа.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCodeLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) {
      setFeedback({ type: 'err', text: 'Введите 6-значный код из команды /link в боте.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ user: TelegramSessionUser }>(
        '/api/auth/telegram',
        { method: 'POST', body: JSON.stringify({ code: code.trim() }) },
        false
      );
      stopPolling();
      setPending(null);
      setCode('');
      onTelegramLogin(res.user);
      onHaptic?.('success');
      setFeedback({ type: 'ok', text: `Вы вошли как ${res.user.displayName}` });
    } catch (err: any) {
      onHaptic?.('error');
      setFeedback({ type: 'err', text: err?.message || 'Неверный или просроченный код.' });
    } finally {
      setBusy(false);
    }
  };

  const polling = telegramStatus?.polling;
  const botUsername = telegramStatus?.botUsername || pending?.botUsername || null;
  const isTokenUnauthorized =
    polling?.lastErrorCode === 401 ||
    /unauthorized/i.test(polling?.lastError || '') ||
    pending?.lastErrorCode === 401;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => {
          onHaptic?.('light');
          setOpen((v) => !v);
        }}
        disabled={loadingData}
        className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-notes border rounded hover:bg-[#174A83]/5 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
          open
            ? 'border-[#174A83] text-[#174A83] font-semibold'
            : 'border-dashed border-[#174A83]/45 text-[#174A83]'
        }`}
        title="Обновить данные и вход через бота"
        aria-label="Обновить данные"
        aria-expanded={open}
      >
        <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
        <span className="hidden sm:inline">Обновить</span>
      </button>

      {open && (
        <div
          className="absolute right-0 mt-2 w-[300px] sm:w-[320px] max-w-[calc(100vw-1rem)] z-50 notebook-card bg-[#F4EBD8]/95 backdrop-blur-[3px] p-3.5 space-y-3 shadow-md"
          role="dialog"
          aria-label="Обновить данные и авторизация через Telegram-бота"
        >
          <div className="flex items-center justify-between border-b border-dashed border-[#174A83]/35 pb-2">
            <span className="font-handwriting text-xl font-bold text-[#174A83] leading-none">
              Обновить данные
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-0.5 text-[#174A83]/75 hover:text-[#174A83] cursor-pointer"
              aria-label="Закрыть меню"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            disabled={loadingData}
            onClick={() => {
              onHaptic?.('light');
              void onRefresh();
              setFeedback({ type: 'ok', text: 'Запрошено обновление пула и статусов.' });
            }}
            className="w-full ink-btn-primary inline-flex items-center justify-center gap-2 px-3 py-1.5 text-sm cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
            <span>Обновить сейчас</span>
          </button>

          <div className="border-t border-dashed border-[#174A83]/30 pt-2.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-notes text-xs font-semibold text-[#174A83] inline-flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5" />
                Вход через Telegram-бота
              </span>
              <span
                className={`font-mono text-[10px] font-semibold ${
                  polling?.active ? 'text-[#397A55]' : 'text-[#C34438]'
                }`}
              >
                {polling?.active ? 'BOT ONLINE' : 'BOT OFFLINE'}
              </span>
            </div>

            {feedback && (
              <div
                className={`p-2 rounded border border-dashed font-notes text-xs leading-snug ${
                  feedback.type === 'ok'
                    ? 'border-[#397A55] text-[#397A55]'
                    : feedback.type === 'err'
                    ? 'border-[#C34438] text-[#C34438]'
                    : 'border-[#174A83]/50 text-[#174A83]'
                }`}
              >
                {feedback.text}
              </div>
            )}

            {isTokenUnauthorized && (
              <div className="p-2 rounded border border-dashed border-[#C34438]/60 bg-[#C34438]/5 font-notes text-[11px] text-[#C34438] leading-snug">
                Telegram отклонил токен (401 Unauthorized). Обновите <code>TELEGRAM_BOT_TOKEN</code> в{' '}
                <strong>Settings &gt; Secrets</strong> через <code>@BotFather</code>.
              </div>
            )}

            {telegramUser ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 p-2 border border-dashed border-[#397A55]/55 rounded">
                  <CheckCircle2 className="w-4 h-4 text-[#397A55] shrink-0" />
                  <div className="min-w-0">
                    <div className="font-notes text-xs font-semibold text-[#174A83] truncate">
                      {telegramUser.displayName}
                    </div>
                    <div className="font-mono text-[10px] text-[#252525]/70 truncate">
                      {telegramUser.username ? `@${telegramUser.username} · ` : ''}ID: {telegramUser.tgId}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onHaptic?.('light');
                    onTelegramLogout();
                    setFeedback({ type: 'info', text: 'Вы вышли из Telegram-сессии.' });
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1 text-xs font-notes border border-dashed border-[#C34438]/60 text-[#C34438] rounded hover:bg-[#C34438]/5 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Выйти из Telegram</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={busy || !telegramStatus?.configured}
                  onClick={() => void startDeepLinkAuth()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-notes border border-[#174A83] text-[#174A83] rounded hover:bg-[#174A83]/10 disabled:opacity-45 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {pending
                      ? 'Ожидание подтверждения…'
                      : botUsername
                      ? `Войти через @${botUsername}`
                      : 'Войти через Telegram-бота'}
                  </span>
                </button>

                {pending?.deepLink && (
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                    <a
                      href={pending.deepLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[#174A83] underline truncate"
                    >
                      <span>Открыть бота</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        stopPolling();
                        setPending(null);
                      }}
                      className="text-[#C34438] underline cursor-pointer shrink-0"
                    >
                      Отмена
                    </button>
                  </div>
                )}

                <form onSubmit={handleCodeLogin} className="space-y-1.5 pt-1 border-t border-dotted border-[#174A83]/25">
                  <div className="font-notes text-[11px] text-[#252525]/75">
                    Или введите 6-значный код из команды <code className="font-mono">/link</code>:
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="123456"
                      className="flex-1 min-w-0 px-2.5 py-1 text-xs font-mono tracking-widest bg-transparent border border-dashed border-[#174A83]/50 rounded focus:outline-none focus:border-[#174A83]"
                    />
                    <button
                      type="submit"
                      disabled={busy || !telegramStatus?.configured || code.length !== 6}
                      className="px-2.5 py-1 text-xs font-notes border border-[#174A83] text-[#174A83] rounded hover:bg-[#174A83]/10 disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      Вход
                    </button>
                  </div>
                </form>
              </div>
            )}

            <div className="border-t border-dotted border-[#174A83]/25 pt-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-notes text-[11px] font-semibold text-[#174A83] inline-flex items-center gap-1">
                  <Globe className="w-3 h-3 shrink-0" />
                  Домен LocalTunnel
                </span>
                <span
                  className={`font-mono text-[10px] font-semibold ${
                    tunnelStatus?.active ? 'text-[#397A55]' : 'text-[#174A83]/75'
                  }`}
                >
                  {tunnelStatus?.active
                    ? tunnelStatus.verified
                      ? 'ПРОВЕРЕН'
                      : 'ONLINE'
                    : tunnelStatus?.connecting || tunnelBusy
                    ? 'ПРОВЕРКА…'
                    : 'OFFLINE'}
                </span>
              </div>
              {tunnelStatus?.active && tunnelStatus.url ? (
                <div className="flex items-center justify-between gap-2">
                  <a
                    href={tunnelStatus.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-[#397A55] underline truncate"
                    title={tunnelStatus.url}
                  >
                    <span className="truncate">{tunnelStatus.url.replace(/^https:\/\//, '')}</span>
                    <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                  {onRestartTunnel && (
                    <button
                      type="button"
                      disabled={tunnelBusy}
                      onClick={() => void onRestartTunnel()}
                      className="font-notes text-[11px] text-[#174A83] underline cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      Обновить
                    </button>
                  )}
                </div>
              ) : (
                onRestartTunnel && (
                  <button
                    type="button"
                    disabled={tunnelBusy}
                    onClick={() => void onRestartTunnel()}
                    className="w-full px-2.5 py-1 text-[11px] font-notes border border-dashed border-[#174A83]/45 text-[#174A83] rounded hover:bg-[#174A83]/5 cursor-pointer disabled:opacity-50"
                  >
                    {tunnelStatus?.connecting || tunnelBusy ? 'Проверяем домен…' : 'Подключить проверенный туннель'}
                  </button>
                )
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenTelegramTab();
              }}
              className="w-full text-center font-notes text-xs text-[#174A83] underline cursor-pointer pt-0.5"
            >
              Открыть раздел Telegram и команды бота
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
