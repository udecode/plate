import type { Descendant, ElementNode, TextNode } from '../../core';

export function h(
  type: string,
  props: Readonly<Record<string, unknown>> | null,
  ...children: Array<Descendant | string>
): ElementNode {
  const normalized: Descendant[] = children.map((c) =>
    typeof c === 'string' ? ({ text: c } satisfies TextNode) : c
  );
  return {
    ...props,
    children: normalized.length > 0 ? normalized : [{ text: '' }],
    type,
  };
}

export { h as jsx };

export function createHyperscript(
  config: {
    readonly elements?: Readonly<
      Record<string, Readonly<Record<string, unknown>>>
    >;
  } = {}
) {
  const elementMap = config.elements ?? {};
  return (
    tag: string,
    props: Readonly<Record<string, unknown>> | null,
    ...children: Array<Descendant | string>
  ): ElementNode => {
    const preset = elementMap[tag] ?? { type: tag };
    const mergedProps = { ...preset, ...props };
    const type = typeof mergedProps.type === 'string' ? mergedProps.type : tag;
    return h(type, mergedProps, ...children);
  };
}
