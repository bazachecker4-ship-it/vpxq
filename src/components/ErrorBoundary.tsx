import React from 'react';
import { isChunkLoadError, triggerGuardedChunkReload } from '../lib/lazyPreload';

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorMessage: error?.message || 'Unexpected runtime error.' };
  }

  componentDidCatch(error: Error) {
    console.error('ErrorBoundary caught error:', error);
    if (isChunkLoadError(error)) {
      triggerGuardedChunkReload();
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F4EBD8] flex items-center justify-center p-6">
          <div className="notebook-card max-w-xl w-full p-6 border-[#C34438]">
            <h1 className="font-handwriting text-3xl text-[#C34438] mb-2">Ошибка отображения интерфейса</h1>
            <p className="font-notes text-sm text-[#252525] mb-4">
              Произошёл сбой при отрисовке страницы. Попробуйте перезагрузить или сбросить локальный кэш сессии.
            </p>
            <pre className="font-mono text-xs border border-dashed border-[#C34438]/55 p-3 rounded overflow-x-auto max-h-60 whitespace-pre-wrap break-all">
              {this.state.errorMessage}
            </pre>
            <div className="flex flex-wrap gap-2 mt-4">
              <button
                onClick={() => window.location.reload()}
                className="ink-btn-primary px-4 py-2 text-sm cursor-pointer"
              >
                Перезагрузить
              </button>
              <button
                onClick={() => {
                  try {
                    localStorage.clear();
                  } catch {
                    // ignore
                  }
                  window.location.reload();
                }}
                className="ink-btn-secondary px-4 py-2 text-sm cursor-pointer"
              >
                Сбросить кэш и открыть
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
