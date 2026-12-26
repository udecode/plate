import { cva } from 'class-variance-authority';
import { type HeadingPlugin, isValidBookmarkSlug } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

export const headingVariants = cva('relative mb-1 scroll-mt-20', {
  variants: {
    level: {
      1: 'mt-[1.6em] pb-1 font-bold font-heading text-[1.625rem] leading-tight tracking-tight sm:text-3xl',
      2: 'mt-[1.4em] pb-px font-heading font-semibold text-[1.375rem] tracking-tight sm:text-2xl',
      3: 'mt-[1em] pb-px font-heading font-semibold text-lg tracking-tight sm:text-xl',
      4: 'mt-[0.75em] font-heading font-semibold text-base tracking-tight sm:text-lg',
      5: 'mt-[0.75em] font-heading font-semibold text-[0.9375rem] tracking-tight sm:text-base',
      6: 'mt-[0.75em] font-heading font-semibold text-sm tracking-tight',
    },
  },
});

export function HeadingElementStatic(
  props: EditorElementProps<typeof HeadingPlugin>
) {
  const { id, level } = props.element;
  const bookmark =
    'bookmark' in props.element ? props.element.bookmark : undefined;
  const tag = `h${level}` as const;
  const headingId = isValidBookmarkSlug(bookmark)
    ? bookmark
    : id
      ? `heading-${id}`
      : undefined;

  return (
    <EditorElement
      as={tag}
      className={headingVariants({ level })}
      {...props}
      attributes={{
        ...props.attributes,
        ...(headingId ? { id: headingId } : {}),
      }}
    >
      {props.children}
    </EditorElement>
  );
}
