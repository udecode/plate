'use client';

import { AlertTriangle, RotateCw } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export {
  ExampleConsole,
  type ExampleConsoleEntry,
  ExampleConsoleProvider,
  useExampleConsole,
  usePreviewEventConsole,
} from './example-console';

type ExampleErrorBoundaryInnerProps = {
  children: React.ReactNode;
  name?: string;
  onRetry: () => void;
};

type ExampleErrorBoundaryState = {
  error: Error | null;
};

class ExampleErrorBoundaryInner extends React.Component<
  ExampleErrorBoundaryInnerProps,
  ExampleErrorBoundaryState
> {
  state: ExampleErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ExampleErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          className="flex min-h-[200px] flex-col items-center justify-center gap-3 p-6 text-center text-sm"
          role="alert"
        >
          <AlertTriangle className="size-5 text-destructive" />
          <div className="space-y-1">
            <p className="font-medium text-foreground">
              {this.props.name
                ? `Preview "${this.props.name}" failed to render.`
                : 'Preview failed to render.'}
            </p>
            <p className="max-w-md font-mono text-xs text-muted-foreground">
              {this.state.error.message}
            </p>
          </div>
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={this.props.onRetry}
          >
            <RotateCw className="mr-1.5 size-3.5" />
            Retry preview
          </Button>
        </div>
      );
    }

    return this.props.children;
  }
}

export function ExampleErrorBoundary({
  children,
  name,
  resetKey = 0,
}: {
  children: React.ReactNode;
  name?: string;
  resetKey?: number;
}) {
  const [retryCount, setRetryCount] = React.useState(0);
  const handleRetry = React.useCallback(() => {
    setRetryCount((count) => count + 1);
  }, []);

  return (
    <ExampleErrorBoundaryInner
      key={`${resetKey}:${retryCount}`}
      name={name}
      onRetry={handleRetry}
    >
      {children}
    </ExampleErrorBoundaryInner>
  );
}

export function ExampleViewportGate({
  children,
  className,
  eager = false,
  fallback,
}: {
  children: React.ReactNode;
  className?: string;
  eager?: boolean;
  fallback: React.ReactNode;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [activated, setActivated] = React.useState(eager);

  React.useEffect(() => {
    if (activated) return undefined;

    const element = containerRef.current;

    if (!element || typeof IntersectionObserver === 'undefined') {
      setActivated(true);

      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setActivated(true);
          observer.disconnect();
        }
      },
      { rootMargin: '100% 0px' }
    );

    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [activated]);

  return (
    <div
      ref={containerRef}
      className={cn('flex min-h-0 size-full shrink grow flex-col', className)}
    >
      {activated ? children : fallback}
    </div>
  );
}

export function DeferredCodeBlock({
  active,
  children,
}: {
  active: boolean;
  children: React.ReactNode;
}) {
  const [idleReady, setIdleReady] = React.useState(false);
  const isReady = active || idleReady;

  React.useEffect(() => {
    if (isReady) return undefined;

    const win = window as Window & {
      cancelIdleCallback?: (id: number) => void;
      requestIdleCallback?: (
        callback: () => void,
        options?: { timeout?: number }
      ) => number;
    };

    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(
        () => {
          setIdleReady(true);
        },
        { timeout: 2000 }
      );

      return () => {
        win.cancelIdleCallback?.(id);
      };
    }

    const timer = setTimeout(() => {
      setIdleReady(true);
    }, 500);

    return () => {
      clearTimeout(timer);
    };
  }, [isReady]);

  return isReady ? children : null;
}
