'use client';

import dynamic from 'next/dynamic';
import * as React from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import type { RegistryItem, RegistryItemFile } from 'shadcn/schema';
import { toast } from 'sonner';

import { Spinner } from '@/components/ui/spinner';
import { BLOCK_FRAME_HEIGHT_PX } from '@/lib/block-frame-height';
import type { createFileTreeForRegistryItemFiles } from '@/lib/rehype-utils';
import { cn } from '@/lib/utils';

type HighlightedFile = RegistryItemFile & { highlightedContent: string };

export type BlockViewerContext = {
  activeFile: string | null;
  dependencies: string[];
  highlightedFiles: HighlightedFile[] | null;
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

async function fetchRegistrySource(itemName: string, query: string) {
  const response = await fetch(
    `/api/registry-source/${encodeURIComponent(itemName)}?${query}`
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

  return data as {
    file?: HighlightedFile | null;
    files?: HighlightedFile[] | null;
  };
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
        'flex min-h-[200px] items-center justify-center overflow-hidden bg-code text-code-foreground md:h-(--height)',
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
        toast.dismiss();
        setIframeKeyState(action);
        onReset?.();
      },
      [onReset]
    );

  const activeFile =
    files.find((file) => file.target === activeFileState)?.target ??
    files[0]?.target ??
    null;
  const isSettledRef = React.useRef(false);
  const requestedHighlightPathsRef = React.useRef(new Set<string>());

  React.useEffect(() => {
    let cancelled = false;
    const hasMissingFiles = files.some(
      (file) =>
        typeof file.content !== 'string' ||
        typeof file.highlightedContent !== 'string'
    );

    if (view === 'code' && hasMissingFiles && !isSettledRef.current) {
      const loadFiles = async () => {
        setIsLoading(true);

        try {
          const { files: innerFiles } = await fetchRegistrySource(
            item.name,
            'lazy=1'
          );

          if (innerFiles && !cancelled) {
            setHighlightedFiles(innerFiles);

            if (!activeFileState && innerFiles.length) {
              setActiveFile(innerFiles[0].target ?? null);
            }
          }
        } catch (error) {
          if (!cancelled) console.error('Failed to load files:', error);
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

    // The plain source stays on screen when highlighting fails.
    void fetchRegistrySource(
      item.name,
      `file=${encodeURIComponent(requestPath)}`
    )
      .then(({ file: highlighted }) => {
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
