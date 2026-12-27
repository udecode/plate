'use no memo';

import { cva } from 'class-variance-authority';
import {
  BlockquotePlugin,
  HeadingPlugin,
  HorizontalRulePlugin,
  ParagraphPlugin,
  domElementSpecFacet,
  isValidBookmarkSlug,
  provide,
} from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

export const PARAGRAPH_DOM_SPEC = Object.freeze({
  className: 'm-0 px-0 py-1',
  tag: 'div',
});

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

const HEADING_DOM_SPECS = Object.freeze({
  1: Object.freeze({ className: headingVariants({ level: 1 }), tag: 'h1' }),
  2: Object.freeze({ className: headingVariants({ level: 2 }), tag: 'h2' }),
  3: Object.freeze({ className: headingVariants({ level: 3 }), tag: 'h3' }),
  4: Object.freeze({ className: headingVariants({ level: 4 }), tag: 'h4' }),
  5: Object.freeze({ className: headingVariants({ level: 5 }), tag: 'h5' }),
  6: Object.freeze({ className: headingVariants({ level: 6 }), tag: 'h6' }),
}) as Readonly<Record<number, Readonly<{ className: string; tag: string }>>>;

export const getHeadingDomSpec = (element: {
  bookmark?: unknown;
  id?: unknown;
  level?: number;
}) => {
  const level = (element.level ?? 1) as 1 | 2 | 3 | 4 | 5 | 6;
  const base = HEADING_DOM_SPECS[level] ?? {
    className: headingVariants({ level }),
    tag: `h${level}`,
  };
  const headingId = isValidBookmarkSlug(element.bookmark)
    ? element.bookmark
    : typeof element.id === 'string' && element.id
      ? `heading-${element.id}`
      : undefined;

  return headingId ? { ...base, attrs: { id: headingId } } : base;
};

export const BLOCKQUOTE_CLASS_NAME =
  'my-1 border-s-[3px] border-foreground/80 ps-4 has-[>:first-child[dir=ltr]]:[direction:ltr] has-[>:first-child[dir=rtl]]:[direction:rtl]';

export const BLOCKQUOTE_DOM_SPEC = Object.freeze({
  className: BLOCKQUOTE_CLASS_NAME,
  tag: 'blockquote',
});

export const HR_DOM_SPEC = Object.freeze({
  attrs: { draggable: 'true', role: 'separator' },
  className:
    'editor-horizontalRule group/selected py-3 after:block after:h-0.5 after:rounded-sm after:bg-border after:transition-colors in-data-[editor-focused=true]:data-[editor-selection-mode~=text]:after:ring-2 in-data-[editor-focused=true]:data-[editor-selection-mode~=text]:after:ring-ring in-data-[editor-focused=true]:data-[editor-selection-mode~=text]:after:ring-offset-2 in-[[contenteditable=true]]:cursor-pointer in-[[contenteditable=true]]:hover:after:bg-muted-foreground/40',
  tag: 'div',
  wrappers: [
    {
      attrs: { 'data-editor-spacer': 'true' },
      className:
        'h-0 overflow-hidden pointer-events-none caret-transparent text-transparent text-[0px] leading-none',
      tag: 'div',
    },
  ],
});

export const ParagraphElementStatic = (
  props: EditorElementProps<typeof ParagraphPlugin>
) => EditorElement({ ...props, className: PARAGRAPH_DOM_SPEC.className });

export const HeadingElementStatic = (
  props: EditorElementProps<typeof HeadingPlugin>
) => {
  const spec = getHeadingDomSpec(props.element);
  const id = 'attrs' in spec ? spec.attrs.id : undefined;

  return EditorElement({
    ...props,
    as: spec.tag,
    attributes: {
      ...props.attributes,
      ...(id ? { id } : {}),
    },
    className: spec.className,
  });
};

export const BlockquoteElementStatic = (
  props: EditorElementProps<typeof BlockquotePlugin>
) =>
  EditorElement({
    ...props,
    as: 'blockquote',
    className: BLOCKQUOTE_CLASS_NAME,
  });

export const BaseBasicBlocksKit = [
  /*#__PURE__*/
  ParagraphPlugin.configure({
    component: ParagraphElementStatic,
  }),
  /*#__PURE__*/
  provide(domElementSpecFacet, {
    renderer: () => PARAGRAPH_DOM_SPEC,
    type: ParagraphPlugin.key,
  }),
  /*#__PURE__*/
  HeadingPlugin.configure({ component: HeadingElementStatic }),
  /*#__PURE__*/
  provide(domElementSpecFacet, {
    renderer: (element) => getHeadingDomSpec(element),
    type: HeadingPlugin.key,
  }),
  /*#__PURE__*/
  BlockquotePlugin.configure({
    component: BlockquoteElementStatic,
  }),
  /*#__PURE__*/
  provide(domElementSpecFacet, {
    renderer: () => BLOCKQUOTE_DOM_SPEC,
    type: BlockquotePlugin.key,
  }),
  HorizontalRulePlugin,
  /*#__PURE__*/
  provide(domElementSpecFacet, {
    renderer: () => HR_DOM_SPEC,
    type: HorizontalRulePlugin.key,
  }),
] as const;
