'use client';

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
