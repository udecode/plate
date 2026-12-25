'use client';

import type { VariantProps } from 'class-variance-authority';
import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import { hasPlugin } from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import {
  externalText,
  hiddenBoundaries,
  nestedRoots,
  decorations,
  type EditorContentProps,
  type EditorPreviewProps,
  NodeSelectionDrag,
  NodeSelectionHighlight,
  EditorContainer as EditorContainerPrimitive,
  EditorContent,
  EditorPreview,
  useEditorReadOnly,
  useEditorSelector,
  useGlobalHistoryShortcuts,
} from 'platejs/react';
import * as React from 'react';

const editorContainerVariants = cva(
  'relative isolate w-full cursor-text select-text overflow-y-auto focus-visible:outline-none print:overflow-visible',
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
  'data-[export-clean-preview]:**:data-comment-id:border-b-transparent! data-[export-clean-preview]:**:data-comment-id:bg-transparent! data-[export-clean-preview]:**:has-[>[data-discussion-block-trigger]]:hidden! data-[export-clean-preview]:**:data-discussion-block-trigger:hidden!';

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
    <EditorContainerPrimitive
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

const editorVariants = cva(
  cn(
    'group/editor ignore-click-outside/toolbar',
    'relative w-full cursor-text select-text overflow-x-hidden whitespace-break-spaces break-words',
    'rounded-md ring-offset-background caret-editor-primary selection:bg-editor-primary selection:text-primary-foreground focus-visible:outline-none',
    'placeholder:text-muted-foreground/80 **:data-editor-placeholder:text-muted-foreground/80 **:data-editor-placeholder:opacity-100! print:**:data-editor-placeholder:hidden **:data-editor-drop-cursor:z-20 **:data-editor-drop-cursor:rounded-full **:data-editor-drop-cursor:bg-editor-primary **:data-editor-inactive-selection:bg-editor-primary/20 **:data-editor-inactive-selection:ring-1 **:data-editor-inactive-selection:ring-inset **:data-editor-inactive-selection:ring-editor-primary/80 dark:**:data-editor-inactive-selection:bg-editor-primary/25 **:data-editor-inactive-selection-caret:z-20 **:data-editor-inactive-selection-caret:w-0.5 **:data-editor-inactive-selection-caret:bg-editor-primary **:data-nav-target:rounded-xs **:data-nav-target:bg-blue-500/10 **:data-nav-target:ring-4 **:data-nav-target:ring-blue-500/10 dark:**:data-nav-target:bg-blue-400/15 dark:**:data-nav-target:ring-blue-400/15 **:data-[nav-target-kind=range]:rounded-xs **:data-[nav-target-kind=range]:bg-blue-500/20 **:data-[nav-target-kind=range]:ring-0 dark:**:data-[nav-target-kind=range]:bg-blue-400/25',
    '[&_strong]:font-bold [print-color-adjust:exact]',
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
        default:
          'min-h-full w-full px-3 pt-2 pb-72 text-base sm:pt-4 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] max-lg:pointer-coarse:pt-2 max-lg:pointer-coarse:ps-3 max-lg:pointer-coarse:pe-9 max-sm:has-[[data-bookmark]]:ps-8 max-lg:pointer-coarse:has-[[data-bookmark]]:ps-8 print:pb-0',
        demo: 'min-h-full w-full px-3 pt-2 pb-72 text-base sm:pt-4 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] max-lg:pointer-coarse:pt-2 max-lg:pointer-coarse:ps-3 max-lg:pointer-coarse:pe-9 max-sm:has-[[data-bookmark]]:ps-8 max-lg:pointer-coarse:has-[[data-bookmark]]:ps-8 print:pb-0',
        fullWidth:
          'min-h-full w-full px-3 pt-2 pb-72 text-base sm:pt-4 sm:ps-[clamp(24px,15%,96px)] sm:pe-[clamp(52px,15%,96px)] max-lg:pointer-coarse:pt-2 max-lg:pointer-coarse:ps-3 max-lg:pointer-coarse:pe-9 lg:pointer-coarse:ps-6 lg:pointer-coarse:pe-9 max-sm:has-[[data-bookmark]]:ps-8 max-lg:pointer-coarse:has-[[data-bookmark]]:ps-8 print:pb-0',
        none: '',
        select:
          'min-h-10 px-2.5 py-1.5 text-base leading-7 data-readonly:cursor-default md:text-sm',
      },
    },
  }
);

export const editorViewFeatures = [
  nestedRoots(),
  decorations(),
  externalText(),
  hiddenBoundaries(),
] as const;

export function Editor({
  className,
  disabled,
  features,
  focused,
  spellCheck,
  variant,
  ref,
  ...props
}: (EditorContentProps & VariantProps<typeof editorVariants>) & {
  ref?: React.Ref<HTMLDivElement>;
}) {
  const readOnly = useEditorReadOnly();
  const isAuthoredPreview = useEditorSelector(
    (current) => {
      const view = hasPlugin(current, AuthoredPlugin)
        ? authoredView(current)
        : null;

      return view !== null && 'preview' in view;
    },
    { dependsOn: 'authored' }
  );

  return (
    <>
      <EditorContent
        features={
          features ? [...editorViewFeatures, ...features] : editorViewFeatures
        }
        ref={ref}
        className={cn(
          editorVariants({
            disabled,
            focused,
            variant,
          }),
          className
        )}
        data-variant={variant ?? 'default'}
        disabled={disabled}
        disableDefaultStyles
        spellCheck={readOnly || isAuthoredPreview ? false : spellCheck}
        {...props}
      />
      <NodeSelectionHighlight className="z-1 bg-(--node-selection-tint) print:hidden" />
      <NodeSelectionDrag className="z-50 border border-editor-primary/25 bg-editor-primary/15 print:hidden" />
    </>
  );
}

export type EditorAction = 'ai' | 'comment' | 'suggestion';

const EditorActionGuardContext = React.createContext<
  ((action: EditorAction) => boolean) | null
>(null);

/**
 * Lets the host intercept editor actions, such as opening a sign-in dialog
 * before a signed-out viewer comments. `guard` returns `false` to block.
 */
export function EditorActionGuardProvider({
  children,
  guard,
}: {
  children: React.ReactNode;
  guard: (action: EditorAction) => boolean;
}) {
  return (
    <EditorActionGuardContext.Provider value={guard}>
      {children}
    </EditorActionGuardContext.Provider>
  );
}

/** The host's action guard, or `null` when no provider is mounted. */
export function useEditorActionGuard() {
  return React.useContext(EditorActionGuardContext);
}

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
