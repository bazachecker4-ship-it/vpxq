import React, { useEffect, useState } from 'react';
import type { MiniBrowserProbeRequest, MiniBrowserProbeResult } from '../types/index.ts';

interface MiniBrowserModalProps {
  isOpen: boolean;
  initialUrl?: string;
  onClose: () => void;
  defaultTrialUrl?: string;
}

export const MiniBrowserModal: React.FC<MiniBrowserModalProps> = ({
  isOpen,
  initialUrl = '',
  onClose,
  defaultTrialUrl = '',
}) => {
  const [url, setUrl] = useState(initialUrl);
  const [uaPreset, setUaPreset] = useState<MiniBrowserProbeRequest['userAgentPreset']>('nexus');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<MiniBrowserProbeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'preview' | 'headers' | 'body' | 'curl'>('preview');
  const [copiedText, setCopiedText] = useState<string | null>(null);

  useEffect(() => {
    if (initialUrl) {
      setUrl(initialUrl);
    } else if (!url && defaultTrialUrl) {
      setUrl(defaultTrialUrl);
    }
  }, [initialUrl, defaultTrialUrl]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const runProbe = async (targetUrl?: string, customHeaders?: Record<string, string>) => {
    const toProbe = (targetUrl || url).trim();
    if (!toProbe) {
      setError('Введите адрес ссылки для проверки.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/public/mini-browser/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: toProbe,
          userAgentPreset: uaPreset,
          customHeaders,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setResult(data);
    } catch (err: any) {
      setError(err?.message || 'Не удалось выполнить запрос через встроенный мини-браузер.');
    } finally {
      setLoading(false);
    }
  };

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(label);
      setTimeout(() => setCopiedText(null), 2500);
    } catch {
      // fallback
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-[#0a1224]/60 backdrop-blur-sm animate-fadeIn">
      <div
        className="w-full max-w-5xl max-h-[92vh] flex flex-col bg-[#fbf9f4] text-[#002b80] border-2 border-[#002b80]/50 shadow-2xl relative rounded-sm overflow-hidden"
        style={{
          backgroundImage:
            'linear-gradient(to right, rgba(0, 43, 128, 0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(0, 43, 128, 0.05) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      >
        {/* Notebook top tab bar & title */}
        <div className="flex items-center justify-between px-3 sm:px-5 py-2.5 bg-[#f0ebd9] border-b-2 border-[#002b80]/30 select-none">
          <div className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-full border border-[#002b80]/60 bg-[#002b80]/20 inline-block" />
            <span className="font-hand text-lg sm:text-xl font-bold tracking-wide">
              Встроенный Мини-Браузер · Инженерный Инспектор Подписок
            </span>
          </div>
          <button
            onClick={onClose}
            className="font-hand text-lg sm:text-xl font-bold px-2 py-0.5 border border-[#002b80]/40 hover:bg-[#002b80]/10 active:scale-95 transition-all text-[#002b80]"
            title="Закрыть (Esc)"
          >
            ✕ Закрыть
          </button>
        </div>

        {/* Address bar & Quick Presets */}
        <div className="p-3 sm:p-4 border-b border-[#002b80]/20 bg-white/70 space-y-2">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <input
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && runProbe()}
                placeholder="https://server/sub/trial/... или ссылка на GitHub фид"
                className="w-full px-3 py-1.5 font-mono text-xs sm:text-sm border-2 border-[#002b80]/40 rounded-sm bg-[#faf8f2] text-[#002b80] focus:outline-none focus:border-[#002b80]"
              />
            </div>

            <select
              value={uaPreset}
              onChange={(e) => setUaPreset(e.target.value as any)}
              className="px-2 py-1.5 font-hand text-xs sm:text-sm border-2 border-[#002b80]/40 bg-[#faf8f2] text-[#002b80] rounded-sm focus:outline-none focus:border-[#002b80]"
              title="Эмулируемый клиент (User-Agent)"
            >
              <option value="nexus">Эмуляция: NEXUS Engine</option>
              <option value="clash">Эмуляция: Clash.Meta</option>
              <option value="shadowrocket">Эмуляция: Shadowrocket iOS</option>
              <option value="singbox">Эмуляция: sing-box</option>
              <option value="v2rayn">Эмуляция: v2rayN Win</option>
              <option value="chrome_android">Эмуляция: Chrome Android</option>
              <option value="safari_ios">Эмуляция: Safari iOS</option>
              <option value="curl">Эмуляция: cURL CLI</option>
            </select>

            <button
              onClick={() => runProbe()}
              disabled={loading}
              className="px-4 py-1.5 font-hand text-base sm:text-lg font-bold bg-[#002b80] text-white hover:bg-[#002060] active:scale-95 transition-all disabled:opacity-50 whitespace-nowrap shadow-sm"
            >
              {loading ? 'Пробиваю…' : 'Отправить запрос ➔'}
            </button>
          </div>

          {/* Quick Preset Shortcuts */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs font-hand text-[#002b80]/80">
            <span className="font-bold">Быстрые адреса:</span>
            {defaultTrialUrl && (
              <button
                type="button"
                onClick={() => {
                  setUrl(defaultTrialUrl);
                  runProbe(defaultTrialUrl);
                }}
                className="px-2 py-0.5 border border-[#002b80]/30 rounded hover:bg-[#002b80]/10 underline underline-offset-2"
              >
                Текущая Универсальная Ссылка
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const sampleUrl = 'https://raw.githubusercontent.com/barry-far/V2ray-Configs/main/All_Configs_Sub.txt';
                setUrl(sampleUrl);
                runProbe(sampleUrl);
              }}
              className="px-2 py-0.5 border border-[#002b80]/30 rounded hover:bg-[#002b80]/10 underline underline-offset-2"
            >
              GitHub Фид (Barry-Far)
            </button>
            <button
              type="button"
              onClick={() => {
                const pingUrl = `${window.location.origin}/api/public/ping`;
                setUrl(pingUrl);
                runProbe(pingUrl);
              }}
              className="px-2 py-0.5 border border-[#002b80]/30 rounded hover:bg-[#002b80]/10 underline underline-offset-2"
            >
              Локальный Ping API
            </button>
          </div>
        </div>

        {/* Error Notification */}
        {error && (
          <div className="m-3 p-2.5 bg-red-50 border-2 border-red-500/50 text-red-700 font-hand text-sm sm:text-base rounded-sm">
            <div className="font-bold">⚠️ Ошибка запроса мини-браузера:</div>
            <div>{error}</div>
          </div>
        )}

        {/* Latency Waterfall & Metric Strip */}
        {result && (
          <div className="p-3 bg-[#f5f0e1]/90 border-b border-[#002b80]/20 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`px-2 py-0.5 text-xs font-bold font-mono uppercase rounded ${
                    result.ok
                      ? 'bg-emerald-700 text-white'
                      : result.httpStatus === 304
                      ? 'bg-sky-700 text-white'
                      : 'bg-rose-700 text-white'
                  }`}
                >
                  HTTP {result.httpStatus} {result.statusText}
                </span>
                <span className="font-mono text-xs text-[#002b80]/80">
                  IP: {result.security.ipAddress} · {result.security.protocolVersion}
                </span>
                {result.cacheHit && (
                  <span className="px-1.5 py-0.5 text-[11px] font-bold bg-amber-100 border border-amber-400 text-amber-900 rounded">
                    ⚡ ETag 304 HIT
                  </span>
                )}
                {result.parsedNodesFound !== undefined && (
                  <span className="px-1.5 py-0.5 text-[11px] font-bold bg-blue-100 border border-blue-400 text-blue-900 rounded font-hand">
                    ✓ Распознано узлов: {result.parsedNodesFound}
                  </span>
                )}
              </div>
              <div className="font-hand text-sm font-bold text-[#002b80]">
                Итоговый RTT: <span className="font-mono">{result.waterfallMs.total} ms</span>
              </div>
            </div>

            {result.httpStatus >= 300 &&
              result.httpStatus < 400 &&
              (result.headers['location'] || '').includes('__cookie_check') && (
                <div className="p-2 bg-amber-50 border border-dashed border-amber-500 text-amber-900 rounded font-hand text-xs sm:text-sm">
                  Превью-домен AI Studio перенаправляет внешние запросы на авторизацию (<code>/__cookie_check.html</code>), поэтому VPN-клиенты получают HTML вместо подписки. Используйте выданный публичный домен <strong>LocalTunnel</strong> (он проверяется и подставляется автоматически в ссылку на главной) или кнопки «Скопировать ключи» / «Скачать файл подписки».
                </div>
              )}

            {result.httpStatus === 511 && (
              <div className="p-2 bg-amber-50 border border-dashed border-amber-500 text-amber-900 rounded font-hand text-xs sm:text-sm flex flex-wrap items-center justify-between gap-2">
                <span>
                  LocalTunnel (<code>loca.lt</code>) показал разовый экран проверки для браузерного <code>User-Agent</code>. Внешние VPN-клиенты (<code>v2rayNG</code>, <code>Happ</code>, <code>Hiddify</code>, <code>Clash</code>, <code>sing-box</code>) или запросы с заголовком <code>Bypass-Tunnel-Reminder</code> проходят напрямую без этого экрана.
                </span>
                <button
                  type="button"
                  onClick={() => void runProbe(url, { 'Bypass-Tunnel-Reminder': 'true' })}
                  className="px-2.5 py-1 border border-[#002b80] bg-[#002b80] text-white rounded text-xs cursor-pointer whitespace-nowrap"
                >
                  Повторить с Bypass-Tunnel-Reminder
                </button>
              </div>
            )}

            {/* Waterfall latency breakdown bars */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 font-mono text-[11px]">
              <div className="p-1 border border-[#002b80]/20 bg-white/60 rounded">
                <span className="text-[#002b80]/60 block text-[10px]">DNS Resolve</span>
                <span className="font-bold text-[#002b80]">{result.waterfallMs.dns} ms</span>
              </div>
              <div className="p-1 border border-[#002b80]/20 bg-white/60 rounded">
                <span className="text-[#002b80]/60 block text-[10px]">TCP Connect</span>
                <span className="font-bold text-[#002b80]">{result.waterfallMs.tcp} ms</span>
              </div>
              <div className="p-1 border border-[#002b80]/20 bg-white/60 rounded">
                <span className="text-[#002b80]/60 block text-[10px]">TLS Handshake</span>
                <span className="font-bold text-[#002b80]">
                  {result.security.isHttps ? `${result.waterfallMs.tls} ms` : 'n/a (HTTP)'}
                </span>
              </div>
              <div className="p-1 border border-[#002b80]/20 bg-white/60 rounded">
                <span className="text-[#002b80]/60 block text-[10px]">TTFB</span>
                <span className="font-bold text-[#002b80]">{result.waterfallMs.ttfb} ms</span>
              </div>
              <div className="p-1 border border-[#002b80]/20 bg-white/60 rounded">
                <span className="text-[#002b80]/60 block text-[10px]">Download</span>
                <span className="font-bold text-[#002b80]">{result.waterfallMs.download} ms</span>
              </div>
            </div>
          </div>
        )}

        {/* Tab Navigation */}
        <div className="flex border-b border-[#002b80]/30 bg-[#f7f3e8] px-3 gap-1 pt-2 font-hand text-sm sm:text-base">
          <button
            onClick={() => setActiveTab('preview')}
            className={`px-3 py-1 border-t-2 border-x-2 rounded-t transition-all ${
              activeTab === 'preview'
                ? 'bg-white border-[#002b80]/50 font-bold -mb-[1px] text-[#002b80]'
                : 'border-transparent text-[#002b80]/60 hover:text-[#002b80]'
            }`}
          >
            Предпросмотр (Preview)
          </button>
          <button
            onClick={() => setActiveTab('headers')}
            className={`px-3 py-1 border-t-2 border-x-2 rounded-t transition-all ${
              activeTab === 'headers'
                ? 'bg-white border-[#002b80]/50 font-bold -mb-[1px] text-[#002b80]'
                : 'border-transparent text-[#002b80]/60 hover:text-[#002b80]'
            }`}
          >
            Заголовки и SSL
          </button>
          <button
            onClick={() => setActiveTab('body')}
            className={`px-3 py-1 border-t-2 border-x-2 rounded-t transition-all ${
              activeTab === 'body'
                ? 'bg-white border-[#002b80]/50 font-bold -mb-[1px] text-[#002b80]'
                : 'border-transparent text-[#002b80]/60 hover:text-[#002b80]'
            }`}
          >
            Тело ответа ({result ? `${result.contentLength} B` : '0 B'})
          </button>
          <button
            onClick={() => setActiveTab('curl')}
            className={`px-3 py-1 border-t-2 border-x-2 rounded-t transition-all ${
              activeTab === 'curl'
                ? 'bg-white border-[#002b80]/50 font-bold -mb-[1px] text-[#002b80]'
                : 'border-transparent text-[#002b80]/60 hover:text-[#002b80]'
            }`}
          >
            Команда cURL
          </button>
        </div>

        {/* Content Body Area */}
        <div className="flex-1 overflow-auto p-3 sm:p-4 bg-white/90">
          {!result && !loading && (
            <div className="py-12 text-center font-hand text-lg text-[#002b80]/70">
              <p>Нажмите «Отправить запрос ➔», чтобы выполнить сетевую проверку ссылки в мини-браузере.</p>
              <p className="text-sm mt-1 text-[#002b80]/50">
                Поддерживаются SSRF-безопасная проверка DNS, замер RTT, декодирование Base64 подписок и инспекция заголовков.
              </p>
            </div>
          )}

          {loading && (
            <div className="py-12 text-center font-hand text-lg text-[#002b80] animate-pulse">
              <div className="inline-block w-6 h-6 border-2 border-[#002b80] border-t-transparent rounded-full animate-spin mb-2" />
              <div>Выполняю DNS-резолвинг, TCP подключение и TLS рукопожатие…</div>
            </div>
          )}

          {result && activeTab === 'preview' && (
            <div className="space-y-3">
              {result.bodySnippetType === 'html' ? (
                <div className="border-2 border-[#002b80]/30 rounded bg-white overflow-hidden">
                  <div className="bg-[#f0ebd9] px-3 py-1 border-b border-[#002b80]/20 text-xs font-mono text-[#002b80]/80">
                    Изолированный HTML Sandbox (JS выключен):
                  </div>
                  <iframe
                    title="MiniBrowser HTML Preview"
                    sandbox=""
                    srcDoc={result.bodyPreview}
                    className="w-full h-80 border-0"
                  />
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-hand font-bold text-sm text-[#002b80]">
                      Тип контента: <span className="font-mono">{result.bodySnippetType}</span> ({result.contentType})
                    </span>
                    <button
                      onClick={() => copyToClipboard(result.bodyPreview, 'snippet')}
                      className="px-2 py-0.5 text-xs font-hand border border-[#002b80]/40 rounded hover:bg-[#002b80]/10 text-[#002b80]"
                    >
                      {copiedText === 'snippet' ? '✓ Скопировано' : 'Копировать фрагмент'}
                    </button>
                  </div>
                  <pre className="p-3 bg-[#faf8f2] border border-[#002b80]/20 rounded font-mono text-xs text-[#002b80] whitespace-pre-wrap break-all max-h-96 overflow-auto">
                    {result.bodyPreview || '(Тело ответа пусто)'}
                  </pre>
                </div>
              )}
            </div>
          )}

          {result && activeTab === 'headers' && (
            <div className="space-y-3 font-hand text-sm">
              <div className="border border-[#002b80]/20 rounded p-2.5 bg-[#faf8f2]">
                <div className="font-bold text-base mb-1 text-[#002b80]">Параметры безопасности & SSL:</div>
                <div className="font-mono text-xs grid grid-cols-1 sm:grid-cols-2 gap-2 text-[#002b80]/90">
                  <div>
                    <span className="font-semibold">Схема:</span> {result.security.isHttps ? 'HTTPS (Шифровано)' : 'HTTP (Открытый)'}
                  </div>
                  <div>
                    <span className="font-semibold">IP-адрес хоста:</span> {result.security.ipAddress}
                  </div>
                  <div>
                    <span className="font-semibold">Протокол:</span> {result.security.protocolVersion}
                  </div>
                  <div>
                    <span className="font-semibold">Шифрокомплект TLS:</span> {result.security.tlsCipher || 'n/a'}
                  </div>
                </div>
              </div>

              <div>
                <div className="font-bold text-base mb-1 text-[#002b80]">HTTP-заголовки ответа ({Object.keys(result.headers).length}):</div>
                <div className="border border-[#002b80]/20 rounded overflow-hidden">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="bg-[#f0ebd9] text-[#002b80] border-b border-[#002b80]/20">
                      <tr>
                        <th className="p-2 border-r border-[#002b80]/20 w-1/3">Заголовок</th>
                        <th className="p-2">Значение</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#002b80]/10">
                      {Object.entries(result.headers).map(([k, v]) => (
                        <tr key={k} className="hover:bg-[#faf8f2]">
                          <td className="p-2 font-semibold text-[#002b80] border-r border-[#002b80]/10">{k}</td>
                          <td className="p-2 break-all text-[#002b80]/90">{v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {result && activeTab === 'body' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-hand font-bold text-sm text-[#002b80]">
                  Сырой payload (байтов: {result.contentLength}):
                </span>
                <button
                  onClick={() => copyToClipboard(result.bodyPreview, 'full_body')}
                  className="px-2 py-0.5 text-xs font-hand border border-[#002b80]/40 rounded hover:bg-[#002b80]/10 text-[#002b80]"
                >
                  {copiedText === 'full_body' ? '✓ Скопировано' : 'Скопировать всё тело'}
                </button>
              </div>
              <textarea
                readOnly
                value={result.bodyPreview}
                className="w-full h-80 p-3 font-mono text-xs border border-[#002b80]/30 rounded bg-[#faf8f2] text-[#002b80] resize-y focus:outline-none"
              />
            </div>
          )}

          {result && activeTab === 'curl' && (
            <div className="space-y-2 font-hand">
              <div className="flex items-center justify-between">
                <span className="font-bold text-sm text-[#002b80]">
                  Готовая команда cURL для выполнения в терминале:
                </span>
                <button
                  onClick={() => copyToClipboard(result.curlCommand, 'curl')}
                  className="px-2 py-0.5 text-xs font-hand border border-[#002b80]/40 rounded hover:bg-[#002b80]/10 text-[#002b80]"
                >
                  {copiedText === 'curl' ? '✓ Скопировано' : 'Скопировать команду'}
                </button>
              </div>
              <pre className="p-3 bg-[#0a1224] text-emerald-400 font-mono text-xs rounded border border-[#002b80]/30 overflow-auto whitespace-pre-wrap break-all">
                {result.curlCommand}
              </pre>
              <p className="text-xs text-[#002b80]/70">
                Команда повторяет метод, User-Agent и перенаправления запроса для точной проверки из консоли Linux или macOS.
              </p>
            </div>
          )}
        </div>

        {/* Footer info bar */}
        <div className="px-3 sm:px-5 py-2 bg-[#f0ebd9] border-t border-[#002b80]/30 flex flex-wrap items-center justify-between text-xs font-hand text-[#002b80]/70">
          <span>SSRF-защита активна · Приватные IP блокируются</span>
          <span>Инженерный блокнот NEXUS</span>
        </div>
      </div>
    </div>
  );
};
