import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  LogOut,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { PublicTunnelStatus, TelegramPollingStatus, TelegramSessionUser, TelegramStatus } from '../types';

interface Props {
  telegramStatus: TelegramStatus | null;
  telegramUser: TelegramSessionUser | null;
  tunnelStatus?: PublicTunnelStatus | null;
  tunnelBusy?: boolean;
  onRestartTunnel?: (provider?: 'localtunnel' | 'localhost.run') => Promise<void>;
  isAdmin: boolean;
  isMiniApp?: boolean;
  miniAppPlatform?: string;
  onHaptic?: (kind?: 'light' | 'medium' | 'success' | 'error') => void;
  onOpenBotLink?: (url: string) => boolean;
  onTelegramLogin: (user: TelegramSessionUser) => void;
  onTelegramLogout: () => void;
  onRefreshOverview: () => Promise<void>;
}

const BOT_MENU_SECTIONS = [
  {
    title: 'Свободный диалог без команд (ИИ-агент)',
    desc: 'Отвечает как живой инженер, уточняет запрос, помнит контекст (/reset) и сам запускает задачи с живым прогрессом.',
  },
  {
    title: 'Пробная подписка (30 мин + QR)',
    desc: 'Auto / Base64 / Clash / sing-box, фильтр РФ/протокола, HTML tap-to-copy ссылки/кода и отправка QR-кода.',
  },
  {
    title: 'Серверы, пинги и ИИ-подбор',
    desc: 'Топ-10 узлов, TCP/TLS/RU фильтры, живая проверка с прогресс-баром [████░░] и Gemini-подбор лучших.',
  },
  {
    title: 'Источники GitHub (66)',
    desc: '33 RU/whitelist + 33 Global списка и сбор 4 свежих RU-фидов с отчётом прямо в чате.',
  },
  {
    title: 'Кнопка Mini App в меню (WebApp)',
    desc: 'setChatMenuButton открывает NEXUS Mini App рядом с полем ввода с BackButton и тактильным откликом.',
  },
  {
    title: 'Код входа на сайт (/link)',
    desc: 'Одноразовый 6-значный код (10 мин) для браузера или авто-вход без пароля внутри Telegram Mini App.',
  },
];

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const TelegramView: React.FC<Props> = ({
  telegramStatus,
  telegramUser,
  tunnelStatus = null,
  tunnelBusy = false,
  onRestartTunnel,
  isAdmin,
  isMiniApp,
  miniAppPlatform,
  onHaptic,
  onOpenBotLink,
  onTelegramLogin,
  onTelegramLogout,
  onRefreshOverview,
}) => {
  const widgetRef = useRef<HTMLDivElement | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedMiniUrl, setCopiedMiniUrl] = useState(false);
  const [pendingDeepLink, setPendingDeepLink] = useState<{
    nonce: string;
    deepLink: string | null;
    pollingActive: boolean;
  } | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Admin controls
  const [botInfo, setBotInfo] = useState<{
    polling?: TelegramPollingStatus;
    me?: any;
    webhook?: any;
  } | null>(null);
  const [testChatId, setTestChatId] = useState('');
  const [testMsg, setTestMsg] = useState(
    'NEXUS VPN Intelligence — тестовое сообщение из панели управления (Long Polling).'
  );

  const polling = botInfo?.polling || telegramStatus?.polling || null;

  // Load official Telegram Login Widget script only when botUsername & token are configured
  useEffect(() => {
    if (telegramUser || !telegramStatus?.authEnabled || !telegramStatus.botUsername) return;
    const container = widgetRef.current;
    if (!container) return;

    window.onNexusTelegramAuth = async (tgPayload) => {
      setBusy(true);
      setFeedback(null);
      try {
        const res = await apiFetch<{ user: TelegramSessionUser }>(
          '/api/auth/telegram',
          { method: 'POST', body: JSON.stringify(tgPayload) },
          false
        );
        onTelegramLogin(res.user);
        setFeedback({ type: 'ok', text: `Вы вошли как ${res.user.displayName}` });
      } catch (err: any) {
        setFeedback({ type: 'err', text: err?.message || 'Ошибка проверки подписи Telegram.' });
      } finally {
        setBusy(false);
      }
    };

    container.innerHTML = '';
    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-widget.js?22';
    script.async = true;
    script.setAttribute('data-telegram-login', telegramStatus.botUsername);
    script.setAttribute('data-size', 'large');
    script.setAttribute('data-onauth', 'onNexusTelegramAuth(user)');
    script.setAttribute('data-request-access', 'write');
    container.appendChild(script);

    return () => {
      delete window.onNexusTelegramAuth;
    };
  }, [telegramStatus?.authEnabled, telegramStatus?.botUsername, telegramUser, onTelegramLogin]);

  const handleCodeLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) {
      setFeedback({ type: 'err', text: 'Введите 6-значный код, полученный командой /link в боте.' });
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
      onTelegramLogin(res.user);
      setCode('');
      setFeedback({ type: 'ok', text: `Успешный вход через код бота: ${res.user.displayName}` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Неверный или просроченный код.' });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, []);

  const handleDeepLinkLogin = async () => {
    setBusy(true);
    setFeedback(null);
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    try {
      const req = await apiFetch<{
        nonce: string;
        deepLink: string | null;
        botUsername: string | null;
        pollingActive: boolean;
        tokenHint?: string | null;
      }>('/api/auth/telegram/request', { method: 'POST' }, false);
      setPendingDeepLink({
        nonce: req.nonce,
        deepLink: req.deepLink,
        pollingActive: req.pollingActive,
      });
      if (req.deepLink && onOpenBotLink) {
        onOpenBotLink(req.deepLink);
      }
      if (!req.pollingActive) {
        setFeedback({
          type: 'err',
          text:
            req.tokenHint ||
            'Ссылка создана, но Long Polling сейчас остановлен. Проверьте TELEGRAM_BOT_TOKEN в Settings > Secrets.',
        });
      }
      pollTimerRef.current = window.setInterval(async () => {
        try {
          const poll = await apiFetch<{
            status: 'pending' | 'approved' | 'rejected' | 'expired';
            user?: TelegramSessionUser;
          }>(`/api/auth/telegram/poll/${encodeURIComponent(req.nonce)}`, {}, false);
          if (poll.status === 'approved' && poll.user) {
            if (pollTimerRef.current !== null) window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
            setPendingDeepLink(null);
            onTelegramLogin(poll.user);
            onHaptic?.('success');
            setFeedback({ type: 'ok', text: `Успешный вход через бота: ${poll.user.displayName}` });
          } else if (poll.status === 'rejected' || poll.status === 'expired') {
            if (pollTimerRef.current !== null) window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
            setPendingDeepLink(null);
            setFeedback({
              type: 'err',
              text:
                poll.status === 'rejected'
                  ? 'Запрос входа отклонён в Telegram.'
                  : 'Срок ссылки истёк. Запросите новую.',
            });
          }
        } catch {
          // ignore transient poll hiccup
        }
      }, 2000);
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Не удалось создать ссылку входа.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSyncCommands = async () => {
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; commandsOk: boolean; menuButtonOk: boolean; error?: string }>(
        '/api/telegram/sync-commands',
        { method: 'POST' }
      );
      if (res.ok) {
        setFeedback({
          type: 'ok',
          text: `Команды синхронизированы (${res.menuButtonOk ? 'кнопка Mini App обновлена' : 'меню команды обновлены'}).`,
        });
      } else {
        setFeedback({ type: 'err', text: res.error || 'Не удалось синхронизировать команды.' });
      }
      await onRefreshOverview();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка синхронизации команд.' });
    } finally {
      setBusy(false);
    }
  };

  const handleInspectBot = async () => {
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const info = await apiFetch<{
        polling?: TelegramPollingStatus;
        me?: any;
        webhook?: any;
      }>('/api/telegram/info');
      setBotInfo(info);
      setFeedback({ type: 'ok', text: 'Получена актуальная информация из Telegram Bot API.' });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Не удалось связаться с Telegram API.' });
    } finally {
      setBusy(false);
    }
  };

  const handleStartPolling = async () => {
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ polling: TelegramPollingStatus }>(
        '/api/telegram/polling/start',
        { method: 'POST' }
      );
      setBotInfo((prev) => ({ ...(prev || {}), polling: res.polling }));
      if (res.polling.active) {
        setFeedback({
          type: 'ok',
          text: `Long Polling запущен${res.polling.botUsername ? ` (@${res.polling.botUsername})` : ''}. Предыдущий webhook снят, команды зарегистрированы.`,
        });
      } else {
        setFeedback({
          type: 'err',
          text: res.polling.lastError || 'Не удалось активировать polling.',
        });
      }
      await onRefreshOverview();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка запуска Long Polling.' });
    } finally {
      setBusy(false);
    }
  };

  const handleStopPolling = async () => {
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ polling: TelegramPollingStatus }>(
        '/api/telegram/polling/stop',
        { method: 'POST' }
      );
      setBotInfo((prev) => ({ ...(prev || {}), polling: res.polling }));
      setFeedback({ type: 'ok', text: 'Long Polling остановлен.' });
      await onRefreshOverview();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка остановки Long Polling.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSendTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch('/api/telegram/send-test', {
        method: 'POST',
        body: JSON.stringify({ chatId: testChatId.trim(), message: testMsg.trim() }),
      });
      setFeedback({ type: 'ok', text: `Сообщение отправлено в чат ${testChatId.trim()}.` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка отправки сообщения.' });
    } finally {
      setBusy(false);
    }
  };

  const pollingActive = Boolean(polling?.active);
  const desiredActive = polling?.desiredActive !== false;
  const watchdogActive = Boolean(polling?.watchdogActive);

  return (
    <div className="space-y-6">
      <div className="border-b border-[#174A83]/25 pb-4 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <p className="font-script text-sm text-[#174A83]">Канал связи, ИИ-агент и Mini App</p>
          <h2 className="font-handwriting text-4xl font-bold text-[#174A83]">Telegram Bot · Long Polling</h2>
          <p className="font-notes text-sm text-[#252525]/80 mt-1">
            Любое сообщение без <code>/</code> команд обрабатывает разговорный ИИ-агент с задачами и прогрессом. Плюс inline-меню, HTML tap-to-copy, кнопка Mini App и вход по коду <code>/link</code>.
          </p>
        </div>
        <div className="flex flex-col sm:items-end gap-1 font-mono text-xs font-semibold whitespace-nowrap">
          <span className={telegramStatus?.configured ? 'text-[#397A55]' : 'text-[#C34438]'}>
            {telegramStatus?.configured ? 'BOT CONFIGURED' : 'BOT NOT CONFIGURED'}
          </span>
          <span className={pollingActive ? 'text-[#397A55]' : desiredActive ? 'text-[#E89A36]' : 'text-[#C34438]'}>
            POLLING: {pollingActive ? 'ACTIVE · 24/7' : desiredActive ? 'АВТОЗАПУСК ВКЛ · ОЖИДАНИЕ' : 'STOPPED'}
          </span>
          {watchdogActive && (
            <span className="text-[#174A83]/80 text-[10px]">WATCHDOG: ON · БЕЗ ПОЛЬЗОВАТЕЛЕЙ</span>
          )}
          {isMiniApp && (
            <span className="text-[#174A83]">MINI APP · {miniAppPlatform || 'tg'}</span>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded border font-mono text-xs flex justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'border-[#397A55] bg-[#397A55]/10 text-[#252525]'
              : 'border-[#C34438] bg-[#C34438]/10 text-[#C34438]'
          }`}
        >
          <span>{feedback.text}</span>
          <button onClick={() => setFeedback(null)} className="underline cursor-pointer shrink-0">OK</button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Telegram User Auth Card */}
        <div className="notebook-card p-5 space-y-4">
          <h3 className="font-handwriting text-2xl font-bold text-[#174A83] flex items-center gap-2">
            <KeyRound className="w-5 h-5" />
            Авторизация через Telegram
          </h3>

          {telegramUser ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3 p-3 border border-dashed border-[#397A55]/55 rounded">
                <CheckCircle2 className="w-6 h-6 text-[#397A55] shrink-0" />
                <div className="min-w-0">
                  <div className="font-mono text-sm font-semibold text-[#174A83] truncate">
                    {telegramUser.displayName}
                  </div>
                  <div className="font-mono text-[11px] text-[#252525]/70">
                    {telegramUser.username ? `@${telegramUser.username} · ` : ''}ID: {telegramUser.tgId}
                  </div>
                </div>
              </div>
              <p className="font-notes text-xs text-[#252525]/75">
                Ваша сессия подтверждена HMAC-подписью. Ваше имя отображается на живом курсоре и в чате с ИИ-агентом.
              </p>
              <button
                onClick={() => {
                  onHaptic?.('light');
                  onTelegramLogout();
                }}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-mono border border-[#C34438]/60 text-[#C34438] rounded hover:bg-[#C34438]/10 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Выйти из Telegram-сессии
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-2 pb-2 border-b border-[#174A83]/15">
                <div className="font-mono text-xs text-[#252525]/75">
                  Вариант 1: Вход через бота в 1 клик (работает без домена виджета)
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || !telegramStatus?.configured}
                    onClick={() => void handleDeepLinkLogin()}
                    className="ink-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm disabled:opacity-40 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>
                      {pendingDeepLink
                        ? 'Ожидаю подтверждение в боте…'
                        : `Войти через @${telegramStatus?.botUsername || 'бота'}`}
                    </span>
                  </button>
                  {pendingDeepLink?.deepLink && (
                    <a
                      href={pendingDeepLink.deepLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-mono text-[#174A83] underline"
                    >
                      <span>Открыть ссылку</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>

              {telegramStatus?.authEnabled ? (
                <div className="space-y-2">
                  <div className="font-mono text-xs text-[#252525]/70">Вариант 2: Официальный виджет Telegram</div>
                  <div ref={widgetRef} className="min-h-[44px]" />
                </div>
              ) : (
                <div className="border border-dashed border-[#C34438]/50 bg-[#C34438]/5 p-3 rounded font-mono text-xs text-[#252525]/80">
                  Виджет входа станет доступен после добавления <code>TELEGRAM_BOT_TOKEN</code> и <code>TELEGRAM_BOT_USERNAME</code> в <strong>Settings &gt; Secrets</strong>.
                </div>
              )}

              <form onSubmit={handleCodeLogin} className="space-y-2 pt-2 border-t border-[#174A83]/15">
                <div className="font-mono text-xs text-[#252525]/75">
                  Вариант 3: Вход по 6-значному коду из бота (команда <code>/link</code> или кнопка в меню)
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    className="w-36 px-3 py-2 text-sm font-mono tracking-widest border border-dashed border-[#174A83]/50 rounded focus:outline-none focus:border-[#174A83]"
                  />
                  <button
                    type="submit"
                    disabled={busy || !telegramStatus?.configured || code.length !== 6}
                    className="ink-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm disabled:opacity-40 cursor-pointer"
                  >
                    Войти
                  </button>
                </div>
              </form>

              {telegramStatus?.botUrl && (
                <a
                  href={telegramStatus.botUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-mono text-[#174A83] underline"
                >
                  Открыть @{telegramStatus.botUsername} в Telegram
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}
        </div>

        {/* Polling Telemetry & Slash Commands */}
        <div className="notebook-card p-5 space-y-4">
          <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">Состояние Long Polling</h3>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 font-mono text-xs tabular-nums">
            <div className="flex justify-between gap-2">
              <span className="text-[#252525]/65">Режим:</span>
              <span className="text-[#174A83] font-semibold">getUpdates (24/7)</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[#252525]/65">Статус:</span>
              <span className={pollingActive ? 'text-[#397A55] font-semibold' : desiredActive ? 'text-[#E89A36] font-semibold' : 'text-[#C34438] font-semibold'}>
                {pollingActive ? 'ACTIVE' : desiredActive ? 'RETRYING' : 'STOPPED'}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[#252525]/65">Автозапуск:</span>
              <span className={desiredActive ? 'text-[#397A55] font-semibold' : 'text-[#252525]/65'}>
                {desiredActive ? 'ВКЛ (авто)' : 'ВЫКЛ'}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[#252525]/65">Событий:</span>
              <span className="text-[#174A83]">{polling?.updatesProcessed ?? 0}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[#252525]/65">Ошибок:</span>
              <span className={(polling?.errorsCount ?? 0) > 0 ? 'text-[#C34438]' : 'text-[#252525]'}>
                {polling?.errorsCount ?? 0}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[#252525]/65">Попытка / повтор:</span>
              <span className="text-[#174A83]">
                {polling?.nextRetryAt ? formatTime(polling.nextRetryAt) : `#${polling?.retryAttempts ?? 0}`}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[#252525]/65">Last update ID:</span>
              <span className="text-[#174A83]">{polling?.lastUpdateId ?? 0}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[#252525]/65">Посл. опрос:</span>
              <span className="text-[#174A83]">{formatTime(polling?.lastPollAt)}</span>
            </div>
          </div>

          {polling?.lastError && (
            <div className="p-2.5 border border-[#C34438]/40 bg-[#C34438]/5 rounded font-mono text-[11px] text-[#C34438] break-words space-y-1.5">
              <div className="font-semibold">
                {polling.lastErrorCode ? `HTTP ${polling.lastErrorCode} · ` : ''}
                {polling.lastError}
              </div>
              {(/unauthorized/i.test(polling.lastError) || polling.lastErrorCode === 401) && (
                <div className="text-[#252525]/85 font-notes text-xs leading-snug border-t border-dashed border-[#C34438]/30 pt-1.5 space-y-0.5">
                  <div>
                    {polling.tokenHint ||
                      'Telegram отклонил токен бота. Обычно это означает, что токен отозван, устарел или скопирован с лишними символами.'}
                  </div>
                  <div>
                    1. Откройте <code className="font-mono text-[10px]">@BotFather</code> → <code className="font-mono text-[10px]">/mybots</code> → выберите бота → <strong>API Token</strong> (или <code className="font-mono text-[10px]">/revoke</code>).
                  </div>
                  <div>
                    2. Обновите секрет <code className="font-mono text-[10px]">TELEGRAM_BOT_TOKEN</code> в <strong>Settings &gt; Secrets</strong> (без кавычек и без префикса <code className="font-mono text-[10px]">bot</code>).
                  </div>
                  <div>
                    3. Перезапустите сервер или нажмите <strong>«Запустить Polling»</strong> ниже.
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="border-t border-[#174A83]/15 pt-3 space-y-1.5">
            <div className="font-mono text-[11px] uppercase tracking-wider text-[#252525]/60 mb-1">
              Команды бота (setMyCommands)
            </div>
            {(telegramStatus?.commands || []).map((c) => (
              <div key={c.command} className="flex items-start gap-3 text-xs">
                <code className="font-mono font-semibold text-[#174A83] w-20 shrink-0">{c.command}</code>
                <span className="font-notes text-[#252525]/85">{c.description}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Inline Button Architecture Map */}
      <div className="notebook-card p-5 space-y-3">
        <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">
          Архитектура inline-кнопок внутри бота
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {BOT_MENU_SECTIONS.map((sec) => (
            <div
              key={sec.title}
              className="border border-dashed border-[#174A83]/40 p-3 rounded space-y-1"
            >
              <div className="font-mono text-xs font-semibold text-[#174A83]">{sec.title}</div>
              <p className="font-notes text-xs text-[#252525]/80">{sec.desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Admin Bot Management */}
      <div className="notebook-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-handwriting text-2xl font-bold text-[#174A83] flex items-center gap-2">
            <ShieldCheck className="w-5 h-5" />
            Управление Long Polling и тестирование (Admin)
          </h3>
          {isAdmin && (
            <div className="flex flex-wrap gap-2">
              <button
                onClick={handleStartPolling}
                disabled={busy || !telegramStatus?.configured}
                aria-pressed={desiredActive}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-notes border rounded disabled:opacity-40 cursor-pointer transition-colors ${
                  desiredActive
                    ? 'border-[#397A55] bg-[#397A55]/15 text-[#397A55] font-semibold'
                    : 'border-[#397A55] text-[#397A55] hover:bg-[#397A55]/10'
                }`}
              >
                <Play className="w-3.5 h-3.5" />
                {pollingActive
                  ? 'Polling активен (авто)'
                  : desiredActive
                  ? 'Автозапуск включён · Повторить'
                  : 'Запустить Polling'}
              </button>
              <button
                onClick={handleStopPolling}
                disabled={busy || (!pollingActive && !desiredActive)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-[#C34438] text-[#C34438] rounded hover:bg-[#C34438]/10 disabled:opacity-40 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Остановить Polling
              </button>
              <button
                onClick={handleInspectBot}
                disabled={busy || !telegramStatus?.configured}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-[#174A83] text-[#174A83] rounded hover:bg-[#174A83]/10 disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                Проверить getMe
              </button>
              <button
                onClick={() => void handleSyncCommands()}
                disabled={busy || !telegramStatus?.configured}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-dashed border-[#174A83] text-[#174A83] rounded hover:bg-[#174A83]/10 disabled:opacity-40 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                Синхронизировать команды и меню
              </button>
            </div>
          )}
        </div>

        {!isAdmin ? (
          <p className="font-mono text-xs text-[#252525]/65">
            Запуск/остановка polling, диагностика <code>getMe</code> и отправка тестовых сообщений доступны только в кабинете администратора (Google-вход).
          </p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <form onSubmit={handleSendTest} className="space-y-3 border border-dashed border-[#174A83]/40 p-4 rounded">
              <div className="font-notes text-base font-semibold text-[#174A83]">Отправить тестовое сообщение</div>
              <input
                type="text"
                value={testChatId}
                onChange={(e) => setTestChatId(e.target.value)}
                placeholder="Chat ID (например 123456789)"
                className="w-full px-3 py-2 text-sm font-mono border border-dashed border-[#174A83]/50 rounded"
              />
              <textarea
                rows={2}
                value={testMsg}
                onChange={(e) => setTestMsg(e.target.value)}
                className="w-full px-3 py-2 text-sm font-notes border border-dashed border-[#174A83]/50 rounded"
              />
              <button
                type="submit"
                disabled={busy || !telegramStatus?.configured || !testChatId.trim()}
                className="ink-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 text-sm disabled:opacity-40 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                Отправить
              </button>
            </form>

            <div className="border border-dashed border-[#174A83]/40 p-4 rounded font-mono text-xs space-y-2">
              <div className="font-semibold text-[#174A83]">Диагностика Telegram API и polling</div>
              {botInfo ? (
                <pre className="text-[11px] whitespace-pre-wrap break-all max-h-48 overflow-y-auto text-[#252525]/85">
                  {JSON.stringify(botInfo, null, 2)}
                </pre>
              ) : (
                <p className="text-[#252525]/60">
                  Нажмите «Проверить getMe», чтобы запросить живой статус бота и убедиться, что webhook отключён.
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="notebook-card-dashed p-4 font-mono text-xs text-[#252525]/80 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-[#174A83]">Настройка бота, Mini App и домена LocalTunnel</div>
          <span
            className={`text-[11px] font-semibold ${
              tunnelStatus?.active ? 'text-[#397A55]' : 'text-[#E89A36]'
            }`}
          >
            {tunnelStatus?.active
              ? `TUNNEL: ${tunnelStatus.provider === 'localtunnel' ? 'LOCALTUNNEL' : 'FALLBACK'} ПРОВЕРЕН`
              : tunnelStatus?.connecting || tunnelBusy
              ? 'TUNNEL: ПРОВЕРКА ПОДКЛЮЧЕНИЯ…'
              : 'TUNNEL: OFFLINE'}
          </span>
        </div>
        <div>• <code>TELEGRAM_BOT_TOKEN</code> — токен от <code>@BotFather</code> (обязательно для Long Polling и проверки входа)</div>
        <div>• <code>TELEGRAM_BOT_USERNAME</code> — имя бота без <code>@</code> (для виджета входа и прямой ссылки)</div>
        {telegramStatus?.siteUrl && (
          <div className="pt-1 flex flex-wrap items-center gap-2">
            <span>• <strong>Mini App URL:</strong></span>
            <code className="px-2 py-0.5 border border-dashed border-[#174A83]/40 rounded text-[#174A83] break-all">
              {telegramStatus.siteUrl}
            </code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(telegramStatus.siteUrl).then(() => {
                  onHaptic?.('success');
                  setCopiedMiniUrl(true);
                  window.setTimeout(() => setCopiedMiniUrl(false), 1800);
                });
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 border border-[#174A83]/35 rounded text-[#174A83] hover:bg-[#174A83]/10 cursor-pointer"
            >
              {copiedMiniUrl ? <Check className="w-3 h-3 text-[#397A55]" /> : <Copy className="w-3 h-3" />}
              <span>{copiedMiniUrl ? 'Скопировано' : 'Копия'}</span>
            </button>
            {tunnelStatus?.active && tunnelStatus.url && (
              <a
                href={tunnelStatus.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2 py-0.5 border border-[#397A55]/50 rounded text-[#397A55] hover:bg-[#397A55]/10"
              >
                <span>Открыть</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            {onRestartTunnel && (
              <button
                type="button"
                disabled={tunnelBusy}
                onClick={() => void onRestartTunnel()}
                className="inline-flex items-center gap-1 px-2 py-0.5 border border-dashed border-[#174A83]/45 rounded text-[#174A83] hover:bg-[#174A83]/10 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${tunnelBusy ? 'animate-spin' : ''}`} />
                <span>Переподключить</span>
              </button>
            )}
            {onRestartTunnel && (
              <button
                type="button"
                disabled={tunnelBusy}
                onClick={() =>
                  void onRestartTunnel(tunnelStatus?.provider === 'localtunnel' ? 'localhost.run' : 'localtunnel')
                }
                className="inline-flex items-center gap-1 px-2 py-0.5 border border-dashed border-[#6B4C9A]/45 rounded text-[#6B4C9A] hover:bg-[#6B4C9A]/10 cursor-pointer disabled:opacity-50"
              >
                <span>
                  {tunnelStatus?.provider === 'localtunnel'
                    ? 'Без пароля (localhost.run)'
                    : 'LocalTunnel'}
                </span>
              </button>
            )}
          </div>
        )}
        <div className="text-[#252525]/65 pt-0.5">
          Бот использует проверенный домен (по умолчанию <code>LocalTunnel</code>) для Mini App (<code>setChatMenuButton</code>), кнопок входа и подписок VPN без <code>302 /__cookie_check.html</code>.
          {tunnelStatus?.provider === 'localtunnel' && tunnelStatus.tunnelPassword && (
            <>
              {' '}Для браузеров/WebView пароль LocalTunnel (1 раз в 7 дней):{' '}
              <code className="text-[#174A83] font-semibold">{tunnelStatus.tunnelPassword}</code> (для VPN-клиентов пароль не требуется; для Mini App без пароля можно переключиться на <code>localhost.run</code>).
            </>
          )}
        </div>
      </div>
    </div>
  );
};
