// src/components/ErrorBoundary.tsx
import React, { Component, ErrorInfo, ReactNode } from 'react';
import { ShieldAlert, RotateCcw } from 'lucide-react';
import BrandLogo from './common/BrandLogo';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
  };

  public static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  public componentDidCatch(error: Error, _errorInfo: ErrorInfo) {
    console.error('Application boundary intercepted an error:', error.name);
  }

  private handleReload = () => {
    this.setState({ hasError: false });
    window.location.href = '/login';
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[100dvh] items-center justify-center bg-[#F4F7FC] p-4 dark:bg-[#060A1B]">
          <div className="card-fintech w-full max-w-md space-y-4 p-8 text-center">
            <BrandLogo size="md" className="mx-auto" />
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-300">
              <ShieldAlert className="h-6 w-6" aria-hidden="true" />
            </div>
            <h1 className="text-xl font-bold text-[#0B122C] dark:text-[#F4F7FF]">
              Something Went Wrong
            </h1>
            <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">
              An unexpected error occurred while rendering this page. No sensitive data was exposed.
            </p>
            <button
              type="button"
              onClick={this.handleReload}
              className="btn-fintech text-sm"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>Return to Safe Sign In</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
