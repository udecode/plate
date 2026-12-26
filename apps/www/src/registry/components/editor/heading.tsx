'use client';

import { cva } from 'class-variance-authority';
import {
  type HeadingPlugin,
  type EditorElementProps,
  EditorElement,
} from 'platejs/react';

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

export function HeadingElement(
  props: EditorElementProps<typeof HeadingPlugin>
) {
  const { level } = props.element;
  const tag = `h${level}` as const;

  return (
    <EditorElement as={tag} className={headingVariants({ level })} {...props}>
      {props.children}
    </EditorElement>
  );
}

const HEADING_DOM_SPECS = Object.freeze({
  1: Object.freeze({ className: headingVariants({ level: 1 }), tag: 'h1' }),
  2: Object.freeze({ className: headingVariants({ level: 2 }), tag: 'h2' }),
  3: Object.freeze({ className: headingVariants({ level: 3 }), tag: 'h3' }),
  4: Object.freeze({ className: headingVariants({ level: 4 }), tag: 'h4' }),
  5: Object.freeze({ className: headingVariants({ level: 5 }), tag: 'h5' }),
  6: Object.freeze({ className: headingVariants({ level: 6 }), tag: 'h6' }),
}) as Readonly<Record<number, Readonly<{ className: string; tag: string }>>>;

HeadingElement.domSpec = ({
  element,
}: {
  element: EditorElementProps<typeof HeadingPlugin>['element'];
}) => {
  const level = element.level ?? 1;

  return (
    HEADING_DOM_SPECS[level] ?? {
      className: headingVariants({ level }),
      tag: `h${level}`,
    }
  );
};
