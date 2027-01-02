'use no memo';

import type { VariantProps } from 'class-variance-authority';
import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import {
  type EditorStaticProps,
  EditorStatic as EditorStaticPrimitive,
} from 'platejs/static';

export const EDITOR_EXPORT_PADDING =
  '0 max(clamp(24px, 12.5%, 64px), calc(50% - 350px))';

export const editorVariants = cva(
  cn(
    'group/editor',
    'relative w-full cursor-text select-text overflow-x-hidden whitespace-break-spaces break-words',
    'rounded-md ring-offset-background caret-editor-primary selection:bg-editor-primary selection:text-primary-foreground focus-visible:outline-none',
    'placeholder:text-muted-foreground **:data-editor-placeholder:text-muted-foreground **:data-editor-placeholder:opacity-100! print:**:data-editor-placeholder:hidden',
    '[&_strong]:font-bold [print-color-adjust:exact]'
  ),
  {
    defaultVariants: {
      variant: 'none',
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
          'max-h-[min(70vh,320px)] w-full overflow-y-auto px-5 py-3 text-base md:text-sm',
        default:
          'size-full px-3 pt-2 pb-[max(18rem,30vh)] text-base sm:px-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pt-4 max-lg:pointer-coarse:px-3 max-lg:pointer-coarse:pt-2 print:pb-0',
        demo: 'size-full px-3 pt-2 pb-[max(18rem,30vh)] text-base sm:px-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pt-4 max-lg:pointer-coarse:px-3 max-lg:pointer-coarse:pt-2 print:pb-0',
        export: 'px-[max(clamp(24px,12.5%,64px),calc(50%-350px))] py-0',
        fullWidth:
          'size-full px-3 pt-2 pb-[max(18rem,30vh)] text-base sm:px-[clamp(24px,15%,96px)] sm:pt-4 max-lg:pointer-coarse:px-3 max-lg:pointer-coarse:pt-2 lg:pointer-coarse:px-6 print:pb-0',
        none: '',
        select:
          'min-h-10 px-2.5 py-1.5 text-base leading-7 data-readonly:cursor-default md:text-sm',
      },
    },
  }
);

export function EditorStatic({
  className,
  style,
  variant,
  ...props
}: EditorStaticProps & VariantProps<typeof editorVariants>) {
  // Exported HTML can be opened offline without the app stylesheet, so the export variant keeps inline padding beside the utility class.
  const resolvedStyle =
    variant === 'export' ? { padding: EDITOR_EXPORT_PADDING, ...style } : style;

  return (
    <EditorStaticPrimitive
      className={cn(editorVariants({ variant }), className)}
      style={resolvedStyle}
      {...props}
    />
  );
}
