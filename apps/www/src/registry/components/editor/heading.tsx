'use client';

import { cn } from 'cn';
import { domElementSpecFacet, draw, PLUGINS, provide } from 'platejs';
import { EditorElement, type EditorElementProps } from 'platejs/react';

import { getHeadingDomSpec, headingVariants } from './basic-blocks-spec';

export { headingVariants };

export function HeadingElement(props: EditorElementProps) {
  const rawLevel = props.element.level;
  const level = (
    typeof rawLevel === 'number' && rawLevel >= 1 && rawLevel <= 6
      ? rawLevel
      : 1
  ) as 1 | 2 | 3 | 4 | 5 | 6;
  const tag = `h${level}` as const;

  return (
    <EditorElement as={tag} className={headingVariants({ level })} {...props}>
      {props.children}
    </EditorElement>
  );
}

HeadingElement.domSpec = ({
  element,
}: {
  element: EditorElementProps['element'];
}) => getHeadingDomSpec(element);

export function detailsSummaryProps(level: unknown) {
  const heading =
    typeof level === 'number' && level >= 1 && level <= 6
      ? (level as 1 | 2 | 3 | 4 | 5 | 6)
      : undefined;
  return {
    tag: heading ? (`h${heading}` as const) : ('div' as const),
    className: cn(
      'editor-detailsSummary min-h-6 font-medium',
      heading && headingVariants({ level: heading }),
      'm-0'
    ),
  };
}

export const detailsSummaryView = provide(
  domElementSpecFacet,
  {
    renderer: (element) =>
      draw({
        ...detailsSummaryProps(element.level),
        attrs: { 'data-details-summary': 'true' },
      }),
    type: PLUGINS.detailsSummary,
  },
  { precedence: 'high' }
);
