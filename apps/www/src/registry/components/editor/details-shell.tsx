'use no memo';

import { cn } from 'cn';
import { DetailsPlugin, DetailsSummaryPlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

import {
  getHeadingAnchorId,
  headingVariants,
} from '@/registry/components/editor/basic-blocks-spec';

export function DetailsElementStatic(props: EditorElementProps) {
  const { element, slots } = props;
  const renderChildren = slots.children as (
    range: Readonly<{ from: number; to: number }>
  ) => EditorElementProps['children'];

  return (
    <EditorElement {...props} as="details" className="my-1">
      {renderChildren({ from: 0, to: 0 })}
      {element.children.length > 1
        ? renderChildren({ from: 1, to: element.children.length - 1 })
        : null}
    </EditorElement>
  );
}

export function DetailsSummaryElementStatic(props: EditorElementProps) {
  const level = props.element.level as 1 | 2 | 3 | 4 | 5 | 6 | undefined;
  const Heading = level ? (`h${level}` as const) : null;
  const anchorId = level
    ? getHeadingAnchorId(props.element, props.nodeKey)
    : undefined;
  return (
    <EditorElement
      {...props}
      as="summary"
      className={level ? 'scroll-mt-20 font-medium' : 'font-medium'}
      attributes={
        anchorId
          ? {
              ...props.attributes,
              id: anchorId,
            }
          : props.attributes
      }
    >
      {Heading ? (
        <Heading className={cn(headingVariants({ level }), 'm-0 inline')}>
          {props.children}
        </Heading>
      ) : (
        props.children
      )}
    </EditorElement>
  );
}

export const BaseDetailsKit = [
  DetailsSummaryPlugin.configure({
    component: DetailsSummaryElementStatic,
  }),
  DetailsPlugin.configure({ component: DetailsElementStatic }),
] as const;
