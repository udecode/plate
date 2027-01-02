'use client';

import * as React from 'react';

import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable';
import { cn } from '@/lib/utils';

import {
  BlockViewerCodeSlot,
  type BlockViewerContext,
  BlockViewerProvider,
  useBlockViewer,
} from './block-viewer-context';
import {
  BlockViewerToolbar,
  InlineBlockViewerToolbar,
} from './block-viewer-toolbar';

export {
  BlockViewerCodeSlot,
  type BlockViewerContext,
  BlockViewerProvider,
  useBlockViewer,
};

export const INLINE_PREVIEW_MAX_HEIGHT_PX = 780;

type BlockPreview =
  | React.ReactNode
  | ((
      props: Pick<BlockViewerContext, 'iframeKey' | 'item'>
    ) => React.ReactNode);

function usePreviewNode(preview: BlockPreview) {
  const { iframeKey, item } = useBlockViewer();

  return typeof preview === 'function' ? preview({ iframeKey, item }) : preview;
}

function BlockPreviewIframe({
  className,
  style,
}: {
  className: string;
  style?: React.CSSProperties;
}) {
  const { iframeKey, item } = useBlockViewer();
  const iframeMinWidth = item.meta?.iframeMinWidth;

  return (
    <div
      className={cn(
        className,
        iframeMinWidth && 'overflow-x-auto overflow-y-hidden'
      )}
      style={style}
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

function BlockViewerView({
  height,
  preview,
}: {
  preview: BlockPreview;
  height?: string;
}) {
  const { resizablePanelRef } = useBlockViewer();
  const previewNode = usePreviewNode(preview);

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
            {previewNode ? (
              <div className="flex size-full flex-col overflow-y-auto">
                {previewNode}
              </div>
            ) : (
              <BlockPreviewIframe className="size-full" />
            )}
          </ResizablePanel>
          <ResizableHandle className="relative hidden w-3 bg-transparent p-0 after:absolute after:top-1/2 after:right-0 after:h-8 after:w-[6px] after:-translate-x-px after:-translate-y-1/2 after:rounded-full after:bg-border after:transition-[height] hover:after:h-10 md:block" />
          <ResizablePanel defaultSize="0%" minSize="0%" />
        </ResizablePanelGroup>
      </div>
    </div>
  );
}

function InlineBlockViewerView({
  height,
  mobileHeight,
  preview,
}: {
  preview: BlockPreview;
  height?: string;
  mobileHeight?: string;
}) {
  const { item } = useBlockViewer();
  const previewNode = usePreviewNode(preview);

  if (!previewNode) {
    return (
      <BlockPreviewIframe
        className="h-(--height) w-full group-data-[view=code]/block-view-wrapper:hidden"
        style={height ? { height } : undefined}
      />
    );
  }

  const explicitHeight =
    height ??
    (item.meta?.iframeHeight ? `${item.meta.iframeHeight}px` : undefined);
  const previewStyle: Record<string, string> = {
    '--inline-preview-max-height':
      explicitHeight ?? `${INLINE_PREVIEW_MAX_HEIGHT_PX}px`,
  };

  if (mobileHeight && explicitHeight) {
    previewStyle['--inline-preview-height'] = explicitHeight;
    previewStyle['--inline-preview-mobile-height'] = mobileHeight;
  } else if (explicitHeight) {
    previewStyle.height = explicitHeight;
  }

  return (
    <div
      className={cn(
        'flex w-full flex-col overflow-y-auto group-data-[view=code]/block-view-wrapper:hidden [&_[data-slot=editor-frame]]:max-h-(--inline-preview-max-height)',
        mobileHeight && explicitHeight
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

export function BlockViewer({
  block = true,
  height,
  mobileHeight,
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
  preview?: BlockPreview;
}) {
  if (!block) {
    return (
      <BlockViewerProvider {...props}>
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
    <BlockViewerProvider {...props}>
      <BlockViewerToolbar />
      <BlockViewerView height={height} preview={preview} />
      <BlockViewerCodeSlot size="default" />
    </BlockViewerProvider>
  );
}

export function BlockCode(
  props: Pick<
    BlockViewerContext,
    'dependencies' | 'highlightedFiles' | 'item' | 'tree'
  >
) {
  return (
    <BlockViewerProvider defaultView="code" {...props}>
      <BlockViewerCodeSlot size="sm" />
    </BlockViewerProvider>
  );
}
