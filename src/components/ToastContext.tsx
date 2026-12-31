import React, { createContext, useCallback, useContext, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastTone = 'ok' | 'info' | 'err';

export interface ToastItem {
  id: string;
  tone: ToastTone;
  text: string;
}

interface ToastContextValue {
  pushToast: (text: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastContextValue>({
  pushToast: () => {},
});

export function useToast() {
  return useContext(ToastContext);
}

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback((text: string, tone: ToastTone = 'ok') => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setItems((prev) => [{ id, tone, text }, ...prev].slice(0, 4));
    window.setTimeout(() => {
      setItems((prev) => prev.filter((item) => item.id !== id));
    }, 3600);
  }, []);

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        aria-live="polite"
        aria-label="Уведомления"
        className="fixed bottom-4 right-4 z-[70] flex flex-col gap-2 w-[calc(100vw-2rem)] max-w-sm pointer-events-none"
      >
        {items.map((item) => {
          const border =
            item.tone === 'err'
              ? 'border-[#C34438] text-[#C34438]'
              : item.tone === 'info'
              ? 'border-[#174A83] text-[#174A83]'
              : 'border-[#397A55] text-[#252525]';
          const Icon = item.tone === 'err' ? AlertCircle : item.tone === 'info' ? Info : CheckCircle2;
          const iconColor =
            item.tone === 'err' ? 'text-[#C34438]' : item.tone === 'info' ? 'text-[#174A83]' : 'text-[#397A55]';

          return (
            <div
              key={item.id}
              className={`pointer-events-auto notebook-card p-3 flex items-start gap-2.5 text-xs font-mono toast-enter ${border}`}
            >
              <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${iconColor}`} />
              <span className="flex-1 leading-snug break-words">{item.text}</span>
              <button
                onClick={() => dismiss(item.id)}
                className="p-0.5 text-[#252525]/50 hover:text-[#252525] cursor-pointer shrink-0"
                aria-label="Закрыть уведомление"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};
