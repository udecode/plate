import type { DOMSpec, ElementNode, TextNode } from '../../core';

type Path = readonly number[];

export interface HtmlRenderSpec {
  readonly decorateTextLeaf?: (
    leaf: TextNode,
    path: Path
  ) => readonly unknown[] | undefined;
  readonly element?: (node: ElementNode, path: Path) => DOMSpec | undefined;
  readonly leaf?: (
    leaf: TextNode,
    node: TextNode,
    path: Path,
    readOnly?: boolean
  ) => DOMSpec | null | undefined;
  readonly renderText?: (
    text: string,
    decorations: readonly unknown[],
    seen: Set<string>
  ) => string;
}
