import * as React from 'react';

export type RenderProp<Props> =
  | React.ReactElement
  | ((props: Props) => React.ReactElement);

// Radix's Slot merges into an element only, so a render function becomes one.
function RenderFunction<Props>({
  render,
  ...props
}: {
  render: (props: Props) => React.ReactElement;
}) {
  return render(props as Props);
}

/**
 * Gives a Radix part the `render` prop that Base UI and `@ui-sdk/react` parts
 * already take. Radix's Slot then composes the handlers and refs, and merges
 * the class names, styles and `data-*` attributes.
 */
export function renderElement<Props>(
  render: RenderProp<Props> | undefined,
  children?: React.ReactNode
) {
  if (!render) return { children };

  const element =
    typeof render === 'function' ? <RenderFunction render={render} /> : render;

  return {
    asChild: true,
    children:
      children === undefined
        ? element
        : React.cloneElement(element, undefined, children),
  };
}
