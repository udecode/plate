import type { Element, Path } from '../../facade';

/** The `childRoots` slot names of `N`, or any slot name when `N` declares none. */
export type ElementContentRootSlot<N extends Element> = N extends {
  childRoots: infer TRoots extends Readonly<Record<string, string>>;
}
  ? Extract<keyof TRoots, string>
  : string;

export type RenderElementSlots<N extends Element = Element> = {
  children: (options?: any) => any;
  contentBoundary: (props: any) => any;
  contentRoot: (slot: ElementContentRootSlot<N>, options?: any) => any;
  externalText: (options: {
    adapter: any;
    ariaLabel: string;
    config?: any;
    fallback?: (children: any) => any;
  }) => any;
};

export type RenderElementProps<N extends Element = Element> = {
  attributes: {
    [key: string]: unknown;
    contentEditable?: false;
    'data-editor-node': 'element';
    ref?: (element: HTMLElement | null) => void;
    className?: string;
    'data-editor-inline'?: true;
    'data-editor-void'?: true;
    dir?: 'auto' | 'ltr' | 'rtl';
    style?: any;
  };
  children: any;
  element: N;
  /** Pre-computed path for static rendering (avoids expensive findPath traversal). */
  path?: Path;
  /** Element-owned primary and named content renderers. */
  slots: RenderElementSlots<N>;
};
