import type { VariantProps } from 'class-variance-authority';
import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import {
  EditorStatic as EditorStaticPrimitive,
  type EditorStaticProps,
} from 'platejs/static';

export const EDITOR_EXPORT_PADDING =
  '0 max(clamp(24px, 12.5%, 64px), calc(50% - 350px))';

export const editorVariants = cva(
  cn(
    'group/editor',
    'relative w-full cursor-text select-text overflow-x-hidden whitespace-break-spaces break-words',
    'rounded-md ring-offset-background focus-visible:outline-none',
    'placeholder:text-muted-foreground/80 **:data-editor-placeholder:top-[auto_!important] **:data-editor-placeholder:text-muted-foreground/80 **:data-editor-placeholder:opacity-100! print:**:data-editor-placeholder:hidden',
    '[print-color-adjust:exact] [&_strong]:font-bold'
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
          'size-full px-[max(clamp(24px,12.5%,64px),calc(50%-350px))] pt-4 pb-72 text-base print:pb-0',
        demo: 'size-full px-[max(clamp(24px,12.5%,64px),calc(50%-350px))] pt-4 pb-72 text-base print:pb-0',
        export: 'px-[max(clamp(24px,12.5%,64px),calc(50%-350px))] py-0',
        fullWidth:
          'size-full px-[clamp(24px,15%,96px)] pt-4 pb-72 text-base print:pb-0',
        none: '',
        select: 'px-3 py-2 text-base data-readonly:w-fit',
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
