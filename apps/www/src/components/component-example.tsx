'use client';

import { RotateCw } from 'lucide-react';
import * as React from 'react';

import {
  DeferredCodeBlock,
  ExampleConsole,
  ExampleConsoleProvider,
  ExampleErrorBoundary,
  ExampleViewportGate,
  useExampleConsole,
  usePreviewEventConsole,
} from '@/components/example-runtime';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { CopyButton, CopyWithClassNames } from './copy-button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

const loadingFallback = (
  <div className="flex min-h-[350px] items-center justify-center text-sm text-muted-foreground">
    Loading preview&hellip;
  </div>
);

function ComponentExampleInner({
  align = 'start',
  caption,
  children,
  className,
  console: consoleEnabled = false,
  eager = false,
  extractClassname,
  extractedClassNames,
  src: _,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  align?: 'center' | 'end' | 'start';
  caption?: React.ReactNode;
  console?: boolean;
  eager?: boolean;
  extractClassname?: boolean;
  extractedClassNames?: string;
  src?: string;
}) {
  const [tab, setTab] = React.useState('preview');
  const [codePreload, setCodePreload] = React.useState(false);
  const [resetKey, setResetKey] = React.useState(0);
  const previewRef = React.useRef<HTMLDivElement>(null);
  const exampleConsole = useExampleConsole();

  usePreviewEventConsole(previewRef, consoleEnabled);

  const [Example, Code, ...Children] = React.Children.toArray(
    children
  ) as Array<React.ReactElement<Record<string, unknown>>>;

  let codeString: string | null = null;

  if (Code?.props['data-rehype-pretty-code-fragment'] !== undefined) {
    const [, ButtonEl] = React.Children.toArray(
      Code.props.children as React.ReactNode
    ) as Array<React.ReactElement<Record<string, unknown>>>;

    codeString =
      (typeof ButtonEl?.props?.value === 'string' && ButtonEl.props.value) ||
      (typeof ButtonEl?.props?.__rawString__ === 'string' &&
        ButtonEl.props.__rawString__) ||
      null;
  }

  const handleReset = () => {
    setResetKey((key) => key + 1);
    exampleConsole?.clear();
  };

  const content = (
    <>
      <Tabs
        className="relative mr-auto w-full"
        value={tab}
        onValueChange={setTab}
      >
        <div className="flex items-center justify-between pb-3">
          <TabsList className="w-full justify-start rounded-none border-b bg-transparent p-0">
            <TabsTrigger
              className="relative flex-none rounded-none border-b-2 border-b-transparent bg-transparent px-4 pt-2 pb-3 font-semibold text-muted-foreground shadow-none transition-none data-[state=active]:border-b-primary data-[state=active]:text-foreground data-[state=active]:shadow-none"
              value="preview"
            >
              Preview
            </TabsTrigger>
            <TabsTrigger
              className="relative flex-none rounded-none border-b-2 border-b-transparent bg-transparent px-4 pt-2 pb-3 font-semibold text-muted-foreground shadow-none transition-none data-[state=active]:border-b-primary data-[state=active]:text-foreground data-[state=active]:shadow-none"
              value="code"
              onFocus={() => setCodePreload(true)}
              onPointerDown={() => setCodePreload(true)}
            >
              Code
            </TabsTrigger>
            {tab === 'preview' && (
              <div className="ml-auto flex items-center pb-1">
                <Button
                  className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
                  size="sm"
                  title="Reset preview"
                  type="button"
                  variant="ghost"
                  onClick={handleReset}
                >
                  <RotateCw className="size-3.5" />
                  <span className="hidden sm:inline">Reset</span>
                </Button>
              </div>
            )}
          </TabsList>
          {extractedClassNames && codeString ? (
            <CopyWithClassNames
              className="absolute top-20 right-4"
              value={codeString}
              classNames={extractedClassNames}
            />
          ) : (
            codeString && (
              <CopyButton
                className="absolute top-20 right-4"
                value={codeString}
              />
            )
          )}
        </div>
        <TabsContent className="rounded-md border" value="preview">
          <div
            ref={previewRef}
            className={cn('flex min-h-[350px] justify-center p-10', {
              'items-center': align === 'center',
              'items-end': align === 'end',
              'items-start': align === 'start',
            })}
          >
            <ExampleViewportGate eager={eager} fallback={loadingFallback}>
              <ExampleErrorBoundary resetKey={resetKey}>
                <div key={resetKey} className="w-full">
                  {Example}
                </div>
              </ExampleErrorBoundary>
            </ExampleViewportGate>
          </div>
        </TabsContent>
        <TabsContent value="code">
          <DeferredCodeBlock active={tab === 'code' || codePreload}>
            <div className="flex flex-col gap-y-4">
              <div className="w-full rounded-md [&_button]:hidden [&_pre]:my-0 [&_pre]:max-h-[350px] [&_pre]:overflow-auto">
                {Code}
              </div>
              {Children?.length ? (
                <div className="rounded-md [&_button]:hidden [&_pre]:my-0 [&_pre]:max-h-[350px] [&_pre]:overflow-auto">
                  {Children}
                </div>
              ) : null}
            </div>
          </DeferredCodeBlock>
        </TabsContent>
      </Tabs>
      {consoleEnabled && <ExampleConsole />}
    </>
  );

  if (caption) {
    return (
      <figure
        className={cn('relative my-4 flex flex-col space-y-2', className)}
        {...props}
      >
        {content}
        <figcaption className="px-1 text-xs text-muted-foreground">
          {caption}
        </figcaption>
      </figure>
    );
  }

  return (
    <div
      className={cn('relative my-4 flex flex-col space-y-2', className)}
      {...props}
    >
      {content}
    </div>
  );
}

export function ComponentExample(
  props: React.ComponentProps<typeof ComponentExampleInner>
) {
  if (!props.console) {
    return <ComponentExampleInner {...props} />;
  }

  return (
    <ExampleConsoleProvider>
      <ComponentExampleInner {...props} />
    </ExampleConsoleProvider>
  );
}
