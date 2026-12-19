import { cva } from 'class-variance-authority';

export const inlineSuggestionVariants = cva('', {
  defaultVariants: { on: 'self' },
  variants: {
    on: {
      // A trigger the element renders as its child paints the element's marks.
      parent:
        '[[data-editor-authored-change]:not([data-editor-authored-kind~=delete])>&]:bg-[var(--suggestion-bg,color-mix(in_oklab,var(--editor-primary,_var(--primary))_14%,var(--background)))]! [[data-editor-authored-change]:not([data-editor-authored-kind~=delete])>&]:text-[var(--suggestion-fg,var(--foreground))]! [[data-editor-authored-kind~=delete]>&]:bg-transparent! [[data-editor-authored-kind~=delete]>&]:text-muted-foreground! [[data-editor-authored-kind~=delete]>&]:line-through',
      self: '[&[data-editor-authored-change]:not([data-editor-authored-kind~=delete])]:bg-[var(--suggestion-bg,color-mix(in_oklab,var(--editor-primary,_var(--primary))_14%,var(--background)))]! [&[data-editor-authored-change]:not([data-editor-authored-kind~=delete])]:text-[var(--suggestion-fg,var(--foreground))]! [&[data-editor-authored-kind~=delete]]:bg-transparent! [&[data-editor-authored-kind~=delete]]:text-muted-foreground! [&[data-editor-authored-kind~=delete]]:line-through',
    },
  },
});
