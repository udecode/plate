'use client';

import {
  type HeadingPlugin,
  type EditorElementProps,
  EditorElement,
} from 'platejs/react';

import { getHeadingDomSpec, headingVariants } from './basic-blocks-spec';

export { headingVariants };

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

HeadingElement.domSpec = ({
  element,
}: {
  element: EditorElementProps<typeof HeadingPlugin>['element'];
}) => getHeadingDomSpec(element);
