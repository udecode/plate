import type { ComponentType, ReactNode } from 'react';

import type { Editor as CoreEditor, Point, Path, Range } from '../../core';
import type {
  EditorViewOptions as RootEditorViewOptions,
  DecorationSource,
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

/** React-specific decoration descriptor supporting range attributes and widget rendering. */
export interface ReactDecoration {
  readonly anchor?: Point;
  readonly as?: 'div' | 'li' | 'span' | 'tr';
  readonly at?: Path | Point;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly block?: boolean;
  readonly copyPolicy?: 'exclude' | 'model';
  readonly focus?: Point;
  readonly from?: Path;
  readonly key?: string;
  readonly kind?: 'atomic' | 'mark' | 'node' | 'replace' | 'widget';
  readonly range?: Range;
  readonly render?: () => ReactNode;
  readonly side?: number;
  readonly to?: Path;
  readonly value?: unknown;
  readonly [key: string]: unknown;
}

/** DecorationSource producing ReactDecoration entries for a React editor. */
export type ReactDecorationSource<E = Editor> = Omit<
  DecorationSource<E>,
  'read'
> & {
  readonly read: (
    ctx: Parameters<DecorationSource<E>['read']>[0]
  ) => readonly ReactDecoration[];
};
