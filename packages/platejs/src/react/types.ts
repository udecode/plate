import type { ComponentType, ReactNode } from 'react';

import type { Editor } from '../core';
import type {
  Decoration,
  DecorationSource,
  EditorViewOptions as CoreEditorViewOptions,
} from '../core/public-types';

/** React component type used to render an editor node. */
export type NodeComponent<TProps = any> = ComponentType<TProps>;

/** Options for creating a React editor view, including propose-only authored mode. */
export interface EditorViewOptions extends CoreEditorViewOptions {
  readonly proposeOnly?: boolean;
}

/** Options configuring read-only scoping when reading a root editor. */
export interface UseRootEditorOptions {
  readonly readOnly?: boolean;
}

declare module '../core/editor-types' {
  interface EditorDomTypeRegistry {
    element: HTMLElement;
    range: globalThis.Range;
  }
}

export type { Editor };

/** React-specific decoration descriptor supporting range attributes, inline/block replaces, and widgets. */
export type ReactDecoration = Decoration<ReactNode>;

/** DecorationSource producing ReactDecoration entries for a React editor. */
export type ReactDecorationSource<E = Editor> = Omit<
  DecorationSource<E, ReactNode>,
  'read'
> & {
  readonly read: (
    ctx: Parameters<DecorationSource<E, ReactNode>['read']>[0]
  ) => readonly ReactDecoration[];
};
