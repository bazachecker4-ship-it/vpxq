import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ExternalLink, Search, Terminal, X } from 'lucide-react';
import { ALL_REAL_SOURCES } from '../data/realSourcesCatalog';
import type { PublicServerItem } from '../types';

export interface PaletteAction {
  id: string;
  group: 'Навигация' | 'Действия' | 'Серверы' | 'Источники GitHub';
  label: string;
  meta: string;
  run?: () => void;
  href?: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  navItems: Array<{ id: string; label: string }>;
  servers: PublicServerItem[];
  onNavigate: (tab: string) => void;
  onRefresh: () => void;
  onRunProbeSample: () => void;
  onMeasurePing: () => void;
}

export const CommandPalette: React.FC<Props> = ({
  open,
  onClose,
  navItems,
  servers,
  onNavigate,
  onRefresh,
  onRunProbeSample,
  onMeasurePing,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIdx(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(t);
  }, [open]);

  const items = useMemo<PaletteAction[]>(() => {
    const q = query.trim().toLowerCase();

    const navActions: PaletteAction[] = navItems.map((n) => ({
      id: `nav_${n.id}`,
      group: 'Навигация',
      label: `Открыть: ${n.label}`,
      meta: `Раздел / ${n.id}`,
      run: () => onNavigate(n.id),
    }));

    const quickActions: PaletteAction[] = [
      {
        id: 'act_refresh',
        group: 'Действия',
        label: 'Обновить сводку, пробную ссылку и пул серверов',
        meta: 'Синхронизация',
        run: onRefresh,
      },
      {
        id: 'act_probe5',
        group: 'Действия',
        label: 'Проверить 5 узлов (DNS / TCP / TLS) сейчас',
        meta: 'Главная · Сетевой зонд',
        run: () => {
          onNavigate('home');
          onRunProbeSample();
        },
      },
      {
        id: 'act_ping',
        group: 'Действия',
        label: 'Измерить пинг браузера до сервера (HTTP + WS)',
        meta: 'Задержка RTT',
        run: onMeasurePing,
      },
    ];

    const serverActions: PaletteAction[] = servers.slice(0, 25).map((s) => ({
      id: `srv_${s.id}`,
      group: 'Серверы',
      label: `${s.protocol.toUpperCase()} · ${s.hostname}:${s.port}`,
      meta: `${s.countryCode} · ${s.probeStatus}${s.latencyMs > 0 ? ` · ${s.latencyMs}ms` : ''}`,
      run: () => onNavigate('home'),
    }));

    const sourceActions: PaletteAction[] = ALL_REAL_SOURCES.map((src) => ({
      id: `src_${src.id}`,
      group: 'Источники GitHub',
      label: src.name,
      meta: `${src.category === 'russia_whitelist' ? 'RU / Whitelist' : 'Global'} · ${src.repo}`,
      href: src.url,
    }));

    const all = [...quickActions, ...navActions, ...serverActions, ...sourceActions];
    if (!q) {
      return [...quickActions, ...navActions].slice(0, 12);
    }

    return all
      .filter((item) => item.label.toLowerCase().includes(q) || item.meta.toLowerCase().includes(q))
      .slice(0, 18);
  }, [query, navItems, servers, onNavigate, onRefresh, onRunProbeSample, onMeasurePing]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((i) => (items.length ? (i + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter' && items[selectedIdx]) {
      e.preventDefault();
      const target = items[selectedIdx];
      if (target.href) {
        itemRefs.current[selectedIdx]?.click();
      } else if (target.run) {
        target.run();
      }
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] bg-[#252525]/45 backdrop-blur-[1px] flex items-start justify-center pt-[10vh] px-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Быстрый поиск и команды"
    >
      <div
        className="notebook-card w-full max-w-xl overflow-hidden toast-enter bg-[#F4EBD8]/92 backdrop-blur-[2px]"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-dashed border-[#174A83]/35">
          <Search className="w-4 h-4 text-[#174A83] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск по вкладкам, серверам, 66 источникам GitHub и командам…"
            className="flex-1 min-w-0 bg-transparent text-xs font-mono text-[#252525] placeholder:text-[#252525]/50 focus:outline-none"
          />
          <button
            onClick={onClose}
            className="p-1 text-[#174A83] hover:bg-[#174A83]/10 rounded cursor-pointer"
            aria-label="Закрыть палитру"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto divide-y divide-[#174A83]/10">
          {items.length === 0 ? (
            <div className="p-8 text-center font-notes text-sm text-[#252525]/65">
              Ничего не найдено. Попробуйте «VLESS», «Telegram», «whitelist» или «Источники».
            </div>
          ) : (
            items.map((item, idx) => {
              const active = idx === selectedIdx;
              const rowClass = `w-full px-4 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                active ? 'bg-[#E89A36]/18 text-[#174A83] wavy-ink-underline' : 'hover:bg-[#174A83]/5 text-[#252525]'
              }`;

              const inner = (
                <>
                  <div className="min-w-0">
                    <div className={`font-notes text-base font-semibold truncate ${active ? 'text-[#174A83]' : 'text-[#174A83]/90'}`}>
                      {item.label}
                    </div>
                    <div className="font-mono text-[10px] truncate text-[#252525]/65">
                      {item.group} · {item.meta}
                    </div>
                  </div>
                  {item.href ? (
                    <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-75" />
                  ) : (
                    <ArrowRight className="w-3.5 h-3.5 shrink-0 opacity-75" />
                  )}
                </>
              );

              if (item.href) {
                return (
                  <a
                    key={item.id}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    href={item.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={onClose}
                    className={rowClass}
                  >
                    {inner}
                  </a>
                );
              }

              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => {
                    item.run?.();
                    onClose();
                  }}
                  className={rowClass}
                >
                  {inner}
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-dashed border-[#174A83]/30 flex items-center justify-between font-notes text-xs text-[#252525]/70">
          <span className="flex items-center gap-1.5">
            <Terminal className="w-3 h-3" />
            ↑↓ выбор · Enter запуск · Esc закрыть
          </span>
          <span>Ctrl+K / Cmd+K</span>
        </div>
      </div>
    </div>
  );
};
