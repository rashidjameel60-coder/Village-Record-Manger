import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected application error',
    };
  }

  render() {
    if (this.state.hasError) {
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message) as {
          error?: string;
          operationType?: string;
          path?: string;
        };
        if (parsed && parsed.error) {
          friendly = `Database access error (${parsed.operationType || 'read/write'} on ${
            parsed.path || 'workspace'
          }): ${parsed.error}`;
        }
      } catch {
        // use raw message
      }

      return (
        <div className="grid min-h-screen place-items-center bg-slate-50 p-6 text-slate-900">
          <div className="w-full max-w-lg rounded-xl border border-red-200 bg-white p-6 shadow-sm">
            <h2 className="font-display text-base font-semibold text-red-800">
              Something went wrong / ایپلیکیشن میں خرابی پیش آئی
            </h2>
            <p className="mt-2 break-words text-xs leading-relaxed text-slate-600">
              {friendly}
            </p>
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: '' })}
                className="rounded-md bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534]"
              >
                Try Again / دوبارہ کوشش کریں
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Reload Page
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
