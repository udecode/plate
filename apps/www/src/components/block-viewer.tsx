'use client';

import {
  Check,
  Fullscreen,
  Monitor,
  RotateCw,
  Smartphone,
  Tablet,
  Terminal,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import * as React from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import type { RegistryItem, RegistryItemFile } from 'shadcn/schema';

import { Button, buttonVariants } from '@/components/ui/button';
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { siteConfig } from '@/config/site';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { BLOCK_FRAME_HEIGHT_PX } from '@/lib/block-frame-height';
import {
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import type { createFileTreeForRegistryItemFiles } from '@/lib/rehype-utils';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

export type BlockViewerContext = {
  activeFile: string | null;
  dependencies: string[];
  highlightedFiles: Array<
    RegistryItemFile & {
      highlightedContent: string;
    }
  > | null;
  isLoading: boolean;
  item: RegistryItem & {
    meta?: {
      descriptionSrc?: string;
      iframeMinWidth?: number;
      isPro?: boolean;
      src?: string;
    };
  };
  iframeKey: number;
  resizablePanelRef: React.RefObject<PanelImperativeHandle | null> | null;
  tree: ReturnType<typeof createFileTreeForRegistryItemFiles> | null;
  view: 'code' | 'preview';
  setActiveFile: (file: string) => void;
  setIframeKey: React.Dispatch<React.SetStateAction<number>>;
  setView: (view: 'code' | 'preview') => void;
};

const LazyBlockViewerCode = dynamic(() =>
  import('./block-viewer-code').then((module) => module.BlockViewerCode)
);

const BlockViewerContext = React.createContext<BlockViewerContext | null>(null);

async function fetchRegistryFiles(itemName: string) {
  const response = await fetch(
    `/api/registry-source/${encodeURIComponent(itemName)}?lazy=1`
  );
  const data: unknown = await response.json();

  if (typeof data !== 'object' || data === null) {
    throw new Error('Registry source returned an invalid response');
  }

  if (!response.ok) {
    throw new Error(
      'error' in data && typeof data.error === 'string'
        ? data.error
        : 'Failed to fetch files'
    );
  }

  return 'files' in data
    ? (data.files as BlockViewerContext['highlightedFiles'])
    : null;
}

async function fetchHighlightedRegistryFile(
  itemName: string,
  filePath: string
) {
  const response = await fetch(
    `/api/registry-source/${encodeURIComponent(itemName)}?file=${encodeURIComponent(filePath)}`
  );
  const data: unknown = await response.json();

  if (typeof data !== 'object' || data === null || !response.ok) {
    return null;
  }

  return 'file' in data
    ? (data.file as
        | NonNullable<BlockViewerContext['highlightedFiles']>[number]
        | null)
    : null;
}

export function useBlockViewer() {
  const context = React.useContext(BlockViewerContext);

  if (!context) {
    throw new Error(
      'useBlockViewer must be used within a BlockViewerProvider.'
    );
  }

  return context;
}

function BlockViewerCodeFallback({ inline }: { inline?: boolean }) {
  return (
    <div
      className={cn(
        'flex min-h-[200px] items-center justify-center overflow-hidden bg-code text-code-foreground group-data-[view=preview]/block-view-wrapper:hidden md:h-(--height)',
        !inline && 'mr-[14px] rounded-xl border'
      )}
    >
      <Spinner />
    </div>
  );
}

export function BlockViewerCodeSlot({
  inline,
  size,
}: {
  inline?: boolean;
  size?: 'default' | 'sm';
}) {
  const { view } = useBlockViewer();

  if (view !== 'code') {
    return null;
  }

  return (
    <React.Suspense fallback={<BlockViewerCodeFallback inline={inline} />}>
      <LazyBlockViewerCode inline={inline} size={size} />
    </React.Suspense>
  );
}

export function BlockViewerProvider({
  children,
  defaultView = 'preview',
  dependencies,
  highlightedFiles: highlightedFilesProp,
  item,
  onReset,
  tree,
}: Pick<
  BlockViewerContext,
  'dependencies' | 'highlightedFiles' | 'item' | 'tree'
> & {
  children: React.ReactNode;
  defaultView?: BlockViewerContext['view'];
  onReset?: () => void;
}) {
  const [view, setView] =
    React.useState<BlockViewerContext['view']>(defaultView);
  const [highlightedFiles, setHighlightedFiles] = React.useState<
    BlockViewerContext['highlightedFiles']
  >(highlightedFilesProp ?? []);
  const files = React.useMemo(() => highlightedFiles ?? [], [highlightedFiles]);
  const [activeFileState, setActiveFile] = React.useState<
    BlockViewerContext['activeFile']
  >(files[0]?.target ?? null);
  const [isLoading, setIsLoading] = React.useState(false);
  const resizablePanelRef = React.useRef<PanelImperativeHandle>(null);
  const [iframeKey, setIframeKeyState] = React.useState(0);

  const setIframeKey: React.Dispatch<React.SetStateAction<number>> =
    React.useCallback(
      (action) => {
        setIframeKeyState(action);
        onReset?.();
      },
      [onReset]
    );

  const activeFile =
    files.find((file) => file.target === activeFileState)?.target ??
    files[0]?.target ??
    null;
  const hasErrorRef = React.useRef(false);
  const isSettledRef = React.useRef(false);
  const requestedHighlightPathsRef = React.useRef(new Set<string>());

  React.useEffect(() => {
    let cancelled = false;
    const hasMissingFiles = files.some(
      (file) =>
        typeof file.content !== 'string' ||
        typeof file.highlightedContent !== 'string'
    );

    if (
      view === 'code' &&
      files.length > 0 &&
      hasMissingFiles &&
      !hasErrorRef.current &&
      !isSettledRef.current
    ) {
      const loadFiles = async () => {
        setIsLoading(true);

        try {
          const innerFiles = await fetchRegistryFiles(item.name);

          if (innerFiles && !cancelled) {
            setHighlightedFiles(innerFiles);

            if (!activeFileState && innerFiles.length) {
              setActiveFile(innerFiles[0].target ?? null);
            }
          }
        } catch (error) {
          if (cancelled) return;
          console.error('Failed to load files:', error);
          hasErrorRef.current = true;
        } finally {
          if (!cancelled) {
            setIsLoading(false);
            isSettledRef.current = true;
          }
        }
      };
      void loadFiles();
    }

    return () => {
      cancelled = true;
    };
  }, [activeFileState, files, item.name, view]);

  React.useEffect(() => {
    if (view !== 'code' || !activeFile) return undefined;

    const currentFile = files.find((file) => file.target === activeFile);
    if (!currentFile || currentFile.highlightedContent) return undefined;

    const requestPath = currentFile.target ?? currentFile.path;
    if (!requestPath || requestedHighlightPathsRef.current.has(requestPath)) {
      return undefined;
    }

    requestedHighlightPathsRef.current.add(requestPath);
    let cancelled = false;

    void fetchHighlightedRegistryFile(item.name, requestPath)
      .then((highlighted) => {
        if (cancelled || !highlighted?.highlightedContent) return;
        setHighlightedFiles((prev) =>
          (prev ?? []).map((entry) =>
            entry.target === currentFile.target &&
            entry.path === currentFile.path
              ? { ...entry, highlightedContent: highlighted.highlightedContent }
              : entry
          )
        );
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeFile, files, item.name, view]);
  const contextValue = React.useMemo(
    () => ({
      activeFile,
      dependencies,
      highlightedFiles,
      iframeKey,
      isLoading,
      item,
      resizablePanelRef,
      setActiveFile,
      setIframeKey,
      setView,
      tree,
      view,
    }),
    [
      activeFile,
      dependencies,
      highlightedFiles,
      iframeKey,
      isLoading,
      item,
      setIframeKey,
      tree,
      view,
    ]
  );

  return (
    <BlockViewerContext.Provider value={contextValue}>
      <div
        id={item.name}
        className="group/block-view-wrapper flex min-w-0 flex-col items-stretch gap-4"
        style={
          {
            '--height': `${item.meta?.iframeHeight ?? BLOCK_FRAME_HEIGHT_PX.default.desktop}px`,
          } as React.CSSProperties
        }
        data-view={view}
      >
        {children}
      </div>
    </BlockViewerContext.Provider>
  );
}

function BlockViewerToolbar({ block }: { block: boolean }) {
  const { item, resizablePanelRef, setIframeKey, setView, view } =
    useBlockViewer();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const installCommand = getRegistryInstallCommand(item.name);
  const clipboardInstallCommand = getRegistryClipboardInstallCommand(item.name);
  const previewUrl =
    item.meta?.src?.replace('?iframe=true', '') ?? `/view/${item.name}`;

  const description = item.meta?.descriptionSrc ?? previewUrl;

  return (
    <div className="flex w-full items-center gap-2 pl-2 md:pr-6">
      <Tabs
        className="hidden shrink-0 sm:flex"
        value={view}
        onValueChange={(value) => {
          setView(value as 'code' | 'preview');
        }}
      >
        <TabsList
          className={cn(
            'h-8! items-center rounded-lg p-1 *:data-[slot=tabs-trigger]:h-6 *:data-[slot=tabs-trigger]:rounded-sm *:data-[slot=tabs-trigger]:px-2 *:data-[slot=tabs-trigger]:text-xs',
            !item.meta?.isPro && 'grid grid-cols-2'
          )}
        >
          <TabsTrigger value="preview">Preview</TabsTrigger>

          {!item.meta?.isPro && <TabsTrigger value="code">Code</TabsTrigger>}
        </TabsList>
      </Tabs>

      {block && (
        <Separator
          orientation="vertical"
          className="mx-2 hidden h-4! sm:flex"
        />
      )}

      {block && (
        <Link
          className="text-sm font-medium underline-offset-2 hover:underline"
          href={toLinkHref(description)}
          target={description.startsWith('/') ? '_self' : '_blank'}
        >
          {item.description}
        </Link>
      )}

      <div className="ml-auto flex min-w-0 items-center gap-2">
        {!block && view === 'preview' && (
          <Button
            className="h-8 gap-1.5 px-2 text-xs text-muted-foreground shadow-none"
            size="sm"
            title="Reset preview"
            type="button"
            variant="ghost"
            onClick={() => {
              setIframeKey((key) => key + 1);
            }}
          >
            <RotateCw className="size-3.5" />
            <span className="hidden sm:inline">Reset</span>
          </Button>
        )}

        {block && (
          <div className="hidden h-8 items-center gap-1.5 rounded-md border p-[3px] shadow-none lg:flex">
            <ToggleGroup
              className="gap-1 *:data-[slot=toggle-group-item]:size-6! *:data-[slot=toggle-group-item]:rounded-sm!"
              defaultValue="100"
              onValueChange={(value) => {
                setView('preview');

                if (resizablePanelRef?.current) {
                  resizablePanelRef.current.resize(`${value}%`);
                }
              }}
              type="single"
            >
              <ToggleGroupItem value="100" title="Desktop">
                <Monitor />
              </ToggleGroupItem>
              <ToggleGroupItem value="60" title="Tablet">
                <Tablet />
              </ToggleGroupItem>
              <ToggleGroupItem value="30" title="Mobile">
                <Smartphone />
              </ToggleGroupItem>
              <Separator orientation="vertical" className="h-4!" />
              <Button
                asChild
                size="icon"
                variant="ghost"
                className="size-6 rounded-sm p-0"
                title="Open in New Tab"
              >
                <Link href={toLinkHref(previewUrl)} target="_blank">
                  <span className="sr-only">Open in New Tab</span>
                  <Fullscreen />
                </Link>
              </Button>
              <Separator orientation="vertical" className="h-4!" />
              <Button
                size="icon"
                variant="ghost"
                className="size-6 rounded-sm p-0"
                title="Refresh Preview"
                onClick={() => {
                  setIframeKey((key) => key + 1);
                }}
              >
                <RotateCw />
                <span className="sr-only">Refresh Preview</span>
              </Button>
            </ToggleGroup>
          </div>
        )}

        {!item.meta?.src &&
          !item.meta?.isPro &&
          item.meta?.registry !== false && (
            <>
              {block && (
                <Separator
                  orientation="vertical"
                  className="mx-1 hidden h-4! lg:flex"
                />
              )}

              <Button
                size="sm"
                variant="outline"
                className="max-w-full min-w-0 gap-1 px-2 shadow-none"
                onClick={() => {
                  copyToClipboard(clipboardInstallCommand);
                }}
              >
                {isCopied ? (
                  <Check className="shrink-0" />
                ) : (
                  <Terminal className="shrink-0" />
                )}

                {block && (
                  <span className="hidden truncate lg:inline">
                    {installCommand}
                  </span>
                )}
              </Button>
            </>
          )}

        {item.meta?.isPro && (
          <>
            {block && (
              <Separator
                orientation="vertical"
                className="mx-1 hidden h-4! lg:flex"
              />
            )}

            <Link
              className={cn(
                buttonVariants(),
                'group relative flex justify-start gap-2 overflow-hidden whitespace-pre rounded-sm',
                'dark:bg-muted dark:text-foreground',
                'hover:ring-2 hover:ring-primary hover:ring-offset-2',
                'transition-shadow duration-300 ease-out',
                'h-[26px] px-2 text-xs'
              )}
              href={toLinkHref(
                item.meta?.descriptionSrc ?? siteConfig.links.spaceTemplate
              )}
              target={
                (
                  item.meta?.descriptionSrc ?? siteConfig.links.spaceTemplate
                ).startsWith('/')
                  ? undefined
                  : '_blank'
              }
            >
              <span
                className={cn(
                  '-mt-12 absolute right-0 h-32 w-8 translate-x-12 rotate-12',
                  'bg-white opacity-10'
                )}
              />
              Get the code
            </Link>
          </>
        )}
      </div>
    </div>
  );
}

function BlockViewerView({
  height,
  preview,
}: {
  preview:
    | React.ReactNode
    | ((props: {
        iframeKey: number;
        item: BlockViewerContext['item'];
      }) => React.ReactNode);
  height?: string;
}) {
  const { iframeKey, item, resizablePanelRef } = useBlockViewer();
  const previewNode =
    typeof preview === 'function' ? preview({ iframeKey, item }) : preview;
  const iframeMinWidth = item.meta?.iframeMinWidth;

  return (
    <div
      className="h-(--height) group-data-[view=code]/block-view-wrapper:hidden"
      style={height ? { height } : undefined}
    >
      <div className="relative grid size-full gap-4">
        <div className="absolute inset-0 right-4 [background-image:radial-gradient(#d4d4d4_1px,transparent_1px)] [background-size:20px_20px] dark:[background-image:radial-gradient(#404040_1px,transparent_1px)]" />
        <ResizablePanelGroup
          className="relative z-10 after:pointer-events-none after:absolute after:inset-0 after:right-3 after:z-0 after:rounded-xl after:bg-surface/50"
          orientation="horizontal"
        >
          <ResizablePanel
            panelRef={resizablePanelRef}
            className="relative z-10 aspect-[4/2.5] overflow-hidden rounded-lg border bg-background md:aspect-auto md:rounded-xl"
            defaultSize="100%"
            minSize="30%"
          >
            {/* <Image
              className="absolute left-0 top-0 z-20 w-[970px] max-w-none bg-background data-[block=sidebar-10]:left-auto data-[block=sidebar-10]:right-0 data-[block=sidebar-11]:-top-1/3 data-[block=sidebar-14]:left-auto data-[block=sidebar-14]:right-0 data-[block=login-01]:max-w-full data-[block=sidebar-13]:max-w-full data-[block=sidebar-15]:max-w-full dark:hidden sm:w-[1280px] md:hidden md:dark:hidden"
              alt={item.name}
              data-block={item.name}
              height={900}
              src={`/images/blocks/${item.name}.png`}
              width={1440}
            />
            <Image
              className="absolute left-0 top-0 z-20 hidden w-[970px] max-w-none bg-background data-[block=sidebar-10]:left-auto data-[block=sidebar-10]:right-0 data-[block=sidebar-11]:-top-1/3 data-[block=sidebar-14]:left-auto data-[block=sidebar-14]:right-0 data-[block=login-01]:max-w-full data-[block=sidebar-13]:max-w-full data-[block=sidebar-15]:max-w-full dark:block sm:w-[1280px] md:hidden md:dark:hidden"
              alt={item.name}
              data-block={item.name}
              height={900}
              src={`/images/blocks/${item.name}-dark.png`}
              width={1440}
            /> */}

            {previewNode ? (
              <div className="flex size-full flex-col overflow-y-auto">
                {previewNode}
              </div>
            ) : (
              <div
                className={cn(
                  'size-full',
                  iframeMinWidth && 'overflow-x-auto overflow-y-hidden'
                )}
              >
                <iframe
                  key={iframeKey}
                  // className="chunk-mode relative z-20 hidden w-full bg-background md:block"
                  className="chunk-mode relative z-20 size-full bg-background"
                  title={item.name}
                  height={item.meta?.iframeHeight ?? '100%'}
                  referrerPolicy="strict-origin-when-cross-origin"
                  sandbox={
                    item.meta?.src
                      ? 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads'
                      : undefined
                  }
                  src={item.meta?.src ?? `/view/${item.name}`}
                  style={
                    iframeMinWidth
                      ? { minWidth: `${iframeMinWidth}px` }
                      : undefined
                  }
                />
              </div>
            )}
          </ResizablePanel>
          <ResizableHandle className="relative hidden w-3 bg-transparent p-0 after:absolute after:top-1/2 after:right-0 after:h-8 after:w-[6px] after:-translate-x-px after:-translate-y-1/2 after:rounded-full after:bg-border after:transition-[height] hover:after:h-10 md:block" />
          <ResizablePanel defaultSize="0%" minSize="0%" />
        </ResizablePanelGroup>
      </div>
    </div>
  );
}

function InlineBlockViewerToolbar() {
  const { item, setIframeKey, setView, view } = useBlockViewer();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const installCommand = getRegistryInstallCommand(item.name);
  const clipboardInstallCommand = getRegistryClipboardInstallCommand(item.name);
  const previewUrl =
    item.meta?.src?.replace('?iframe=true', '') ??
    (item.meta?.isPro
      ? siteConfig.links.spaceIframe.replace(/\?(?:embed=1|iframe=true)$/, '')
      : `/blocks/${item.name}`);
  const proCtaHref =
    item.meta?.descriptionSrc ?? siteConfig.links.spaceTemplate;

  return (
    <div className="flex w-full items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5">
      {item.meta?.isPro ? (
        <span className="font-mono text-[11px] tracking-[0.06em] text-muted-foreground uppercase">
          Preview
        </span>
      ) : (
        <Tabs
          value={view}
          onValueChange={(value) => {
            setView(value as 'code' | 'preview');
          }}
        >
          <TabsList className="grid h-7! grid-cols-2 items-center rounded-md p-0.5 *:data-[slot=tabs-trigger]:h-6 *:data-[slot=tabs-trigger]:rounded-sm *:data-[slot=tabs-trigger]:px-2.5 *:data-[slot=tabs-trigger]:text-xs">
            <TabsTrigger value="preview">Preview</TabsTrigger>
            <TabsTrigger value="code">Code</TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      <div className="ml-auto flex items-center gap-1">
        {view === 'preview' && (
          <Button
            className="h-7 gap-1.5 px-2 text-xs text-muted-foreground shadow-none"
            size="sm"
            title="Reset preview"
            type="button"
            variant="ghost"
            onClick={() => {
              setIframeKey((key) => key + 1);
            }}
          >
            <RotateCw className="size-3.5" />
            <span className="hidden sm:inline">Reset</span>
          </Button>
        )}

        {!item.meta?.src &&
          !item.meta?.isPro &&
          item.meta?.registry !== false && (
            <Button
              size="icon"
              variant="ghost"
              className="size-7 text-muted-foreground shadow-none"
              title={installCommand}
              type="button"
              onClick={() => {
                copyToClipboard(clipboardInstallCommand);
              }}
            >
              {isCopied ? (
                <Check className="size-3.5" />
              ) : (
                <Terminal className="size-3.5" />
              )}
              <span className="sr-only">Copy install command</span>
            </Button>
          )}

        {previewUrl && (
          <Button
            asChild
            size="icon"
            variant="ghost"
            className="size-7 text-muted-foreground shadow-none"
            title="Open in new tab"
          >
            <Link href={toLinkHref(previewUrl)} target="_blank">
              <Fullscreen className="size-3.5" />
              <span className="sr-only">Open in new tab</span>
            </Link>
          </Button>
        )}

        {item.meta?.isPro && (
          <Link
            className={cn(
              buttonVariants(),
              'group relative ml-1 flex h-[26px] justify-start gap-2 overflow-hidden whitespace-pre rounded-sm px-2 text-xs',
              'dark:bg-muted dark:text-foreground',
              'hover:ring-2 hover:ring-primary hover:ring-offset-2',
              'transition-shadow duration-300 ease-out'
            )}
            href={toLinkHref(proCtaHref)}
            target={proCtaHref.startsWith('/') ? undefined : '_blank'}
          >
            <span
              className={cn(
                '-mt-12 absolute right-0 h-32 w-8 translate-x-12 rotate-12',
                'bg-white opacity-10'
              )}
            />
            Get the code
          </Link>
        )}
      </div>
    </div>
  );
}

export const INLINE_PREVIEW_MAX_HEIGHT_PX = 780;

function InlineBlockViewerView({
  height,
  mobileHeight,
  preview,
}: {
  preview:
    | React.ReactNode
    | ((props: {
        iframeKey: number;
        item: BlockViewerContext['item'];
      }) => React.ReactNode);
  height?: string;
  mobileHeight?: string;
}) {
  const { iframeKey, item } = useBlockViewer();
  const previewNode =
    typeof preview === 'function' ? preview({ iframeKey, item }) : preview;
  const iframeMinWidth = item.meta?.iframeMinWidth;
  const explicitHeight =
    height ??
    (item.meta?.iframeHeight ? `${item.meta.iframeHeight}px` : undefined);
  const hasResponsiveHeight = Boolean(mobileHeight && explicitHeight);

  if (previewNode) {
    const maxHeight = explicitHeight ?? `${INLINE_PREVIEW_MAX_HEIGHT_PX}px`;
    const previewStyle: Record<string, string> = {
      '--inline-preview-max-height': maxHeight,
    };

    if (hasResponsiveHeight && mobileHeight && explicitHeight) {
      previewStyle['--inline-preview-height'] = explicitHeight;
      previewStyle['--inline-preview-mobile-height'] = mobileHeight;
    } else if (explicitHeight) {
      previewStyle.height = explicitHeight;
    }

    return (
      <div
        className={cn(
          'flex w-full flex-col overflow-y-auto group-data-[view=code]/block-view-wrapper:hidden [&_[data-slot=editor-frame]]:max-h-(--inline-preview-max-height)',
          hasResponsiveHeight
            ? 'h-(--inline-preview-mobile-height) md:h-(--inline-preview-height)'
            : !explicitHeight && 'min-h-[350px] max-h-[780px] md:min-h-[460px]'
        )}
        data-inline-preview=""
        style={previewStyle}
      >
        {previewNode}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'h-(--height) w-full group-data-[view=code]/block-view-wrapper:hidden',
        iframeMinWidth && 'overflow-x-auto overflow-y-hidden'
      )}
      style={height ? { height } : undefined}
    >
      <iframe
        key={iframeKey}
        className="chunk-mode relative z-20 size-full bg-background"
        title={item.name}
        height={item.meta?.iframeHeight ?? '100%'}
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox={
          item.meta?.src
            ? 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads'
            : undefined
        }
        src={item.meta?.src ?? `/view/${item.name}`}
        style={iframeMinWidth ? { minWidth: `${iframeMinWidth}px` } : undefined}
      />
    </div>
  );
}

export function BlockViewer({
  block = true,
  height,
  mobileHeight,
  onReset,
  preview,
  ...props
}: Pick<
  BlockViewerContext,
  'dependencies' | 'highlightedFiles' | 'item' | 'tree'
> & {
  block?: boolean;
  height?: string;
  mobileHeight?: string;
  onReset?: () => void;
  preview?:
    | React.ReactNode
    | ((props: {
        iframeKey: number;
        item: BlockViewerContext['item'];
      }) => React.ReactNode);
}) {
  if (!block) {
    return (
      <BlockViewerProvider onReset={onReset} {...props}>
        <div className="overflow-hidden rounded-xl border bg-background">
          <InlineBlockViewerToolbar />
          <InlineBlockViewerView
            height={height}
            mobileHeight={mobileHeight}
            preview={preview}
          />
          <BlockViewerCodeSlot inline size="sm" />
        </div>
      </BlockViewerProvider>
    );
  }

  return (
    <BlockViewerProvider onReset={onReset} {...props}>
      <BlockViewerToolbar block={block} />
      <BlockViewerView height={height} preview={preview} />
      <BlockViewerCodeSlot size="default" />
    </BlockViewerProvider>
  );
}

export function BlockCode({
  ...props
}: Pick<
  BlockViewerContext,
  'dependencies' | 'highlightedFiles' | 'item' | 'tree'
>) {
  return (
    <BlockViewerProvider defaultView="code" {...props}>
      <BlockViewerCodeSlot size="sm" />
    </BlockViewerProvider>
  );
}
