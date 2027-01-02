'use client';

import * as React from 'react';

import { Index } from '@/__registry__';
import {
  BlockViewer,
  type BlockViewerContext,
} from '@/components/block-viewer';
import { getDemoHost } from '@/components/demo-hosts';
import {
  ExampleConsole,
  ExampleConsoleProvider,
  ExampleErrorBoundary,
  ExampleViewportGate,
  useExampleConsole,
  usePreviewEventConsole,
} from '@/components/example-runtime';
import {
  generatedPropSchemas,
  parseGeneratedItem,
  parseGeneratedProp,
  parseRegistryItem,
} from '@/lib/generated-props';
import { cn } from '@/lib/utils';
import { getAppPreview } from '@/previews';
import { useMounted } from '@/registry/hooks/use-mounted';

import { Icons } from './icons';

function LoadingPreview({ hasExplicitHeight }: { hasExplicitHeight: boolean }) {
  return (
    <div
      className={cn(
        'preview flex size-full items-center justify-center p-0 text-sm text-muted-foreground',
        !hasExplicitHeight && 'min-h-[350px] md:min-h-[460px]'
      )}
    >
      <Icons.spinner className="mr-2 size-4 animate-spin" />
      Loading&hellip;
    </div>
  );
}

function PreviewSurface({
  align,
  consoleEnabled,
  eager,
  height,
  name,
  padding,
  preview,
  resetKey,
}: {
  align: 'center' | 'end' | 'start';
  consoleEnabled: boolean;
  eager: boolean;
  height?: string;
  name: string;
  padding?: 'md';
  preview: React.ReactNode;
  resetKey: number;
}) {
  const mounted = useMounted();
  const containerRef = React.useRef<HTMLDivElement>(null);

  usePreviewEventConsole(containerRef, consoleEnabled && mounted);

  const fallback = <LoadingPreview hasExplicitHeight={Boolean(height)} />;

  return (
    <div
      ref={containerRef}
      className={cn(
        'preview relative flex min-h-0 w-full shrink grow flex-col p-0',
        !height && 'min-h-[350px] md:min-h-[460px]',
        padding === 'md' && 'p-4',
        {
          'items-center': align === 'center',
          'items-end': align === 'end',
          'items-start': align === 'start',
        }
      )}
    >
      <ExampleViewportGate eager={eager} fallback={fallback}>
        <React.Suspense fallback={fallback}>
          {eager || mounted ? (
            <ExampleErrorBoundary name={name} resetKey={resetKey}>
              <div
                key={resetKey}
                className={cn(
                  'min-h-0 w-full shrink grow',
                  align === 'start' &&
                    'grid min-w-0 grid-rows-[minmax(0,1fr)] [&>*]:min-w-0'
                )}
              >
                {preview}
              </div>
            </ExampleErrorBoundary>
          ) : (
            fallback
          )}
        </React.Suspense>
      </ExampleViewportGate>
    </div>
  );
}

function ComponentPreviewInner({
  align = 'start',
  caption,
  children,
  className,
  console: consoleEnabled = false,
  description,
  eager = false,
  eagerPreview,
  extractClassname,
  extractedClassNames,
  height,
  mobileHeight,
  name,
  padding,
  type,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  name: string;
  __dependencies__?: string;
  __highlightedFiles__?: string;
  __item__?: string;
  __tree__?: string;
  align?: 'center' | 'end' | 'start';
  caption?: React.ReactNode;
  console?: boolean;
  dependencies?: string[];
  description?: string;
  eager?: boolean;
  eagerPreview?: React.ReactNode;
  extractClassname?: boolean;
  extractedClassNames?: string;
  height?: string;
  hideCode?: boolean;
  highlightedFiles?: BlockViewerContext['highlightedFiles'];
  item?: BlockViewerContext['item'];
  mobileHeight?: string;
  padding?: 'md';
  tree?: BlockViewerContext['tree'];
  type?: 'block' | 'component' | 'example';
}) {
  const exampleConsole = useExampleConsole();
  const registryEntry: unknown = Index[name];
  const appPreview = registryEntry ? undefined : getAppPreview(name);
  const Component = eagerPreview
    ? undefined
    : (getDemoHost(name) ?? Index[name]?.component ?? appPreview?.component);

  const Preview =
    eagerPreview ??
    (Component ? (
      React.createElement(Component, {
        ...props,
        id: props.id ?? name.replace('-demo', ''),
      })
    ) : (
      <p className="text-sm text-muted-foreground">
        Component{' '}
        <code className="relative rounded bg-muted px-[0.3rem] py-[0.2rem] font-mono text-sm">
          {name}
        </code>{' '}
        not found in registry.
      </p>
    ));

  const item =
    props.item ??
    parseGeneratedItem(props.__item__) ??
    parseRegistryItem(registryEntry) ??
    (appPreview
      ? {
          description: appPreview.description,
          meta: { registry: false },
          name: appPreview.name,
          title: appPreview.title,
          type: 'registry:example' as const,
        }
      : null);

  if (!item) {
    return (
      <div className={cn('mt-4 mb-12', className)} id={name}>
        <ExampleErrorBoundary name={name}>{Preview}</ExampleErrorBoundary>
      </div>
    );
  }

  const effectiveHeight =
    height ??
    (item.meta?.iframeHeight ? `${item.meta.iframeHeight}px` : undefined);

  const content = (
    <>
      <BlockViewer
        block={false}
        dependencies={
          props.dependencies ??
          parseGeneratedProp(
            props.__dependencies__ ?? '[]',
            generatedPropSchemas.dependencies
          )
        }
        height={height}
        highlightedFiles={
          props.highlightedFiles ??
          parseGeneratedProp(
            props.__highlightedFiles__ ?? '[]',
            generatedPropSchemas.highlightedFiles
          )
        }
        item={item}
        mobileHeight={mobileHeight}
        onReset={exampleConsole?.clear}
        preview={({ iframeKey }) => (
          <PreviewSurface
            align={align}
            consoleEnabled={consoleEnabled}
            eager={eager}
            height={effectiveHeight}
            name={name}
            padding={padding}
            preview={Preview}
            resetKey={iframeKey}
          />
        )}
        tree={
          props.tree ??
          parseGeneratedProp(props.__tree__ ?? '[]', generatedPropSchemas.tree)
        }
      />
      {consoleEnabled && <ExampleConsole />}
    </>
  );

  if (caption) {
    return (
      <figure className={cn('mt-4 mb-12', className)}>
        {content}
        <figcaption className="mt-2 px-1 text-xs text-muted-foreground">
          {caption}
        </figcaption>
      </figure>
    );
  }

  return <div className={cn('mt-4 mb-12', className)}>{content}</div>;
}

export function ComponentPreview(
  props: React.ComponentProps<typeof ComponentPreviewInner>
) {
  if (!props.console) {
    return <ComponentPreviewInner {...props} />;
  }

  return (
    <ExampleConsoleProvider>
      <ComponentPreviewInner {...props} />
    </ExampleConsoleProvider>
  );
}
