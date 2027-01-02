'use client';

import type { VariantProps } from 'class-variance-authority';
import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import {
  EditorPreview,
  type EditorPreviewProps,
  NodeSelectionDrag,
  NodeSelectionHighlight,
  PlateView,
  type PlateViewProps,
  useEditor,
  useEditorReadOnly,
  useGlobalHistoryShortcuts,
} from 'platejs/react';
import * as React from 'react';

import { useIsEditorPreviewMode } from '@/registry/lib/editor-facets';

const editorContainerVariants = cva(
  'relative isolate w-full cursor-text select-text overflow-y-auto has-[[data-slot=fixed-toolbar]]:scroll-pt-12 focus-visible:outline-none print:overflow-visible',
  {
    defaultVariants: {
      variant: 'default',
    },
    variants: {
      variant: {
        comment: cn(
          'flex flex-wrap justify-between gap-1 px-1 py-0.5 text-base md:text-sm',
          'rounded-md border-0 bg-transparent outline-none',
          'has-aria-disabled:border-input has-aria-disabled:bg-muted'
        ),
        default: 'min-h-0 flex-1',
        select: cn(
          'group rounded-md border border-input ring-offset-background focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 has-aria-invalid:border-destructive',
          'has-data-readonly:cursor-default has-data-readonly:border-border/70 has-data-readonly:bg-muted/30 has-data-readonly:focus-within:ring-0 has-data-readonly:focus-within:ring-offset-0'
        ),
      },
    },
  }
);

// Set by the export popover on the frame, or on the editable without one,
// while the chosen format drops comments.
const EXPORT_CLEAN_PREVIEW_CLASS =
  'data-[export-clean-preview]:[&_[data-highlight^="comment"]]:bg-transparent! data-[export-clean-preview]:[&_[data-highlight^="comment"]]:no-underline! data-[export-clean-preview]:[&::highlight(editor-comment)]:bg-transparent! data-[export-clean-preview]:[&::highlight(editor-comment)]:no-underline! data-[export-clean-preview]:[&::highlight(editor-comment-2)]:bg-transparent! data-[export-clean-preview]:[&::highlight(editor-comment-2)]:no-underline! data-[export-clean-preview]:[&::highlight(editor-comment-hover)]:bg-transparent! data-[export-clean-preview]:[&::highlight(editor-comment-hover)]:no-underline! data-[export-clean-preview]:[&::highlight(editor-comment-active)]:bg-transparent! data-[export-clean-preview]:[&::highlight(editor-comment-active)]:no-underline! data-[export-clean-preview]:[&_::highlight(editor-comment)]:bg-transparent! data-[export-clean-preview]:[&_::highlight(editor-comment)]:no-underline! data-[export-clean-preview]:[&_::highlight(editor-comment-2)]:bg-transparent! data-[export-clean-preview]:[&_::highlight(editor-comment-2)]:no-underline! data-[export-clean-preview]:[&_::highlight(editor-comment-hover)]:bg-transparent! data-[export-clean-preview]:[&_::highlight(editor-comment-hover)]:no-underline! data-[export-clean-preview]:[&_::highlight(editor-comment-active)]:bg-transparent! data-[export-clean-preview]:[&_::highlight(editor-comment-active)]:no-underline! data-[export-clean-preview]:**:has-[>[data-discussion-block-trigger]]:hidden! data-[export-clean-preview]:**:data-discussion-block-trigger:hidden!';

export function EditorFrame({
  className,
  ref,
  ...props
}: React.ComponentProps<'div'>) {
  const frameRef = React.useRef<HTMLDivElement>(null);

  useGlobalHistoryShortcuts({ scope: frameRef });

  const setRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      frameRef.current = node;
      if (typeof ref === 'function') {
        return ref(node);
      }
      if (ref) {
        ref.current = node;
      }
    },
    [ref]
  );

  return (
    <div
      ref={setRef}
      className={cn(
        'relative flex h-full max-h-full min-h-0 w-full min-w-0 flex-col print:h-auto print:max-h-none',
        EXPORT_CLEAN_PREVIEW_CLASS,
        className
      )}
      data-slot="editor-frame"
      {...props}
    />
  );
}

export function EditorContainer({
  className,
  variant,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof editorContainerVariants>) {
  return (
    <div
      className={cn(
        'ignore-click-outside/toolbar',
        editorContainerVariants({ variant }),
        className
      )}
      data-slot="editor-container"
      {...props}
    />
  );
}

const DEFAULT_EDITOR_VARIANT_CLASS =
  'min-h-full w-full px-3 pt-2 pb-[max(18rem,30vh)] text-base sm:pt-4 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] max-lg:pointer-coarse:pt-2 max-lg:pointer-coarse:ps-3 max-lg:pointer-coarse:pe-9 max-sm:has-[[data-bookmark]]:ps-8 max-lg:pointer-coarse:has-[[data-bookmark]]:ps-8 print:pb-0';

const editorVariants = cva(
  cn(
    'group/editor ignore-click-outside/toolbar',
    'relative w-full cursor-text select-text overflow-x-clip whitespace-break-spaces break-words',
    'rounded-md ring-offset-background caret-editor-primary selection:bg-editor-primary selection:text-primary-foreground focus-visible:outline-none aria-readonly:focus-visible:ring-2 aria-readonly:focus-visible:ring-ring/60 aria-readonly:focus-visible:ring-inset',
    'placeholder:text-muted-foreground [&>[data-placeholder]]:relative [&>[data-placeholder]]:before:pointer-events-none [&>[data-placeholder]]:before:absolute [&>[data-placeholder]]:before:text-muted-foreground [&>[data-placeholder]]:before:content-[attr(data-placeholder)] print:[&>[data-placeholder]]:before:hidden **:data-editor-placeholder:text-muted-foreground **:data-editor-placeholder:opacity-100! print:**:data-editor-placeholder:hidden **:data-editor-drop-cursor:z-20 **:data-editor-drop-cursor:rounded-full **:data-editor-drop-cursor:bg-editor-primary **:data-editor-inactive-selection:bg-editor-primary/20 **:data-editor-inactive-selection:ring-1 **:data-editor-inactive-selection:ring-inset **:data-editor-inactive-selection:ring-editor-primary/80 dark:**:data-editor-inactive-selection:bg-editor-primary/25 [&::highlight(editor-inactive-selection)]:bg-editor-primary/20 dark:[&::highlight(editor-inactive-selection)]:bg-editor-primary/25 **:data-editor-inactive-selection-caret:z-20 **:data-editor-inactive-selection-caret:w-0.5 **:data-editor-inactive-selection-caret:bg-editor-primary **:data-nav-target:rounded-xs **:data-nav-target:bg-blue-500/10 **:data-nav-target:ring-4 **:data-nav-target:ring-blue-500/10 dark:**:data-nav-target:bg-blue-400/15 dark:**:data-nav-target:ring-blue-400/15 **:data-[nav-target-kind=range]:rounded-xs **:data-[nav-target-kind=range]:bg-blue-500/20 **:data-[nav-target-kind=range]:ring-0 dark:**:data-[nav-target-kind=range]:bg-blue-400/25',
    '[&_strong]:font-bold [print-color-adjust:exact] [&_[data-editor-node=element]:has([data-discussion-block-trigger])]:relative',
    EXPORT_CLEAN_PREVIEW_CLASS,
    '[--node-selection-tint:color-mix(in_oklab,var(--editor-primary,_var(--primary))_16%,transparent)] dark:[--node-selection-tint:color-mix(in_oklab,var(--editor-primary,_var(--primary))_22%,transparent)]'
  ),
  {
    defaultVariants: {
      variant: 'default',
    },
    variants: {
      disabled: {
        true: 'cursor-not-allowed opacity-50',
      },
      focused: {
        true: 'ring-2 ring-ring ring-offset-2',
      },
      variant: {
        ai: 'w-full px-0 text-base md:text-sm',
        aiChat:
          'max-h-[min(70vh,320px)] w-full overflow-y-auto px-3 py-2 text-base md:text-sm',
        comment: cn(
          'rounded-none border-none bg-transparent text-base md:text-sm'
        ),
        default: DEFAULT_EDITOR_VARIANT_CLASS,
        demo: DEFAULT_EDITOR_VARIANT_CLASS,
        fullWidth:
          'min-h-full w-full px-3 pt-2 pb-[max(18rem,30vh)] text-base sm:pt-4 sm:ps-[clamp(24px,15%,96px)] sm:pe-[clamp(52px,15%,96px)] max-lg:pointer-coarse:pt-2 max-lg:pointer-coarse:ps-3 max-lg:pointer-coarse:pe-9 lg:pointer-coarse:ps-6 lg:pointer-coarse:pe-9 max-sm:has-[[data-bookmark]]:ps-8 max-lg:pointer-coarse:has-[[data-bookmark]]:ps-8 print:pb-0',
        none: '',
        select:
          'min-h-10 px-2.5 py-1.5 text-base leading-7 data-readonly:cursor-default md:text-sm',
      },
    },
  }
);

export const editorViewFeatures = [] as const;

export function Editor({
  className,
  disabled,
  focused,
  onMount,
  readOnly: readOnlyProp,
  ref,
  spellCheck,
  variant,
  ...props
}: PlateViewProps &
  VariantProps<typeof editorVariants> & {
    ref?: React.Ref<HTMLDivElement>;
  }) {
  const editor = useEditor();
  const editorReadOnly = useEditorReadOnly();
  const readOnly = readOnlyProp ?? (editorReadOnly || Boolean(disabled));
  const isAuthoredPreview = useIsEditorPreviewMode(editor);
  const handleMount = React.useCallback(
    (mounted: Parameters<NonNullable<PlateViewProps['onMount']>>[0]) => {
      const host = (mounted?.host ?? null) as HTMLDivElement | null;
      if (typeof ref === 'function') {
        ref(host);
      } else if (ref) {
        ref.current = host;
      }
      onMount?.(mounted);
    },
    [onMount, ref]
  );

  return (
    <>
      <PlateView
        className={cn(
          editorVariants({
            disabled,
            focused,
            variant,
          }),
          className
        )}
        data-editor="true"
        data-variant={variant ?? 'default'}
        onMount={handleMount}
        readOnly={readOnly}
        spellCheck={readOnly || isAuthoredPreview ? false : spellCheck}
        {...props}
      />
      <NodeSelectionHighlight className="z-1 bg-(--node-selection-tint) print:hidden" />
      <NodeSelectionDrag className="z-50 border border-editor-primary/25 bg-editor-primary/15 print:hidden" />
    </>
  );
}

export {
  type EditorAction,
  EditorActionGuardProvider,
  useEditorActionGuard,
} from './editor-action-guard';

export function EditorView({
  className,
  variant,
  ...props
}: EditorPreviewProps & VariantProps<typeof editorVariants>) {
  return (
    <EditorPreview
      {...props}
      className={cn(editorVariants({ variant }), className)}
      data-variant={variant ?? 'default'}
    />
  );
}
