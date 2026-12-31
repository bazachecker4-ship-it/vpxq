import React from 'react';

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
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6">
          <div className="notebook-card max-w-xl w-full p-6 border-[#C34438]">
            <h1 className="font-handwriting text-3xl text-[#C34438] mb-2">System Exception Captured</h1>
            <p className="font-notes text-sm text-[#252525] mb-4">
              An unexpected error occurred while accessing application state or Firestore.
            </p>
            <pre className="font-mono text-xs bg-[#F4EBD8] border border-[#C34438]/40 p-3 rounded overflow-x-auto max-h-60 whitespace-pre-wrap break-all">
              {this.state.errorMessage}
            </pre>
            <button
              onClick={() => window.location.reload()}
              className="mt-4 px-4 py-2 text-sm font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 transition-colors cursor-pointer"
            >
              Reload Console
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
