import type { ComponentType, ReactNode } from 'react';

import type { Editor as CoreEditor } from '../../core';
import type {
  Decoration,
  DecorationSource,
  EditorViewOptions as RootEditorViewOptions,
} from '../root';

/** React component type used to render an editor node. */
export type NodeComponent<TProps = any> = ComponentType<TProps>;

/** Options for creating a React editor view, including propose-only authored mode. */
export interface EditorViewOptions extends RootEditorViewOptions {
  readonly proposeOnly?: boolean;
}

/** Options configuring read-only scoping when reading a root editor. */
export interface UseRootEditorOptions {
  readonly readOnly?: boolean;
}

declare module '../../core/editor-types' {
  interface EditorDomTypeRegistry {
    element: HTMLElement;
    range: globalThis.Range;
  }
}

/** Plate React editor instance type aliased from the core editor. */
export type Editor<_T = any, _U = any, _V = any> = CoreEditor<_T, _U, _V>;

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
