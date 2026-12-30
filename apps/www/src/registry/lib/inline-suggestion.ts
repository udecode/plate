import { cva } from 'class-variance-authority';

export const inlineSuggestionVariants = cva('', {
  defaultVariants: { on: 'self' },
  variants: {
    on: {
      // A trigger the element renders as its child paints the element's marks.
      parent:
        '[[data-suggestion]:not([data-suggestion-kind~=delete])>&]:bg-[var(--suggestion-bg,color-mix(in_oklab,var(--editor-primary,_var(--primary))_14%,transparent))]! [[data-suggestion]:not([data-suggestion-kind~=delete])>&]:text-[var(--suggestion-fg,var(--foreground))]! [[data-suggestion-kind~=delete]>&]:bg-transparent! [[data-suggestion-kind~=delete]>&]:text-muted-foreground! [[data-suggestion-kind~=delete]>&]:line-through',
      self: '[&[data-suggestion]:not([data-suggestion-kind~=delete])]:bg-[var(--suggestion-bg,color-mix(in_oklab,var(--editor-primary,_var(--primary))_14%,transparent))]! [&[data-suggestion]:not([data-suggestion-kind~=delete])]:text-[var(--suggestion-fg,var(--foreground))]! [&[data-suggestion-kind~=delete]]:bg-transparent! [&[data-suggestion-kind~=delete]]:text-muted-foreground! [&[data-suggestion-kind~=delete]]:line-through',
      // Non-void inline elements (such as links) paint only when they do not
      // wrap nested suggestion runs so translucent tints never double-stack.
      text: '[&[data-suggestion]:not([data-suggestion-kind~=delete])]:text-[var(--suggestion-fg,var(--foreground))]! [&[data-suggestion]:not([data-suggestion-kind~=delete]):not(:has([data-suggestion]))]:bg-[var(--suggestion-bg,color-mix(in_oklab,var(--editor-primary,_var(--primary))_14%,transparent))]! [&[data-suggestion]:not([data-suggestion-kind~=delete]):not(:has([data-suggestion])):hover]:bg-[var(--suggestion-hover,color-mix(in_oklab,var(--editor-primary,_var(--primary))_22%,transparent))]! [&[data-suggestion-kind~=delete]]:bg-transparent! [&[data-suggestion-kind~=delete]]:text-muted-foreground! [&[data-suggestion-kind~=delete]]:line-through',
    },
  },
});
