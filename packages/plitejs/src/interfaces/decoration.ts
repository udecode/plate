import type { Properties as CSSProperties } from 'csstype';

import type { Editor, NodeKey, RootKey } from './editor';
import type { NodeEntry } from './node';
import type { Path } from './path';
import type { Point } from './point';
import type { Range } from './range';

type DecorationAttributeValue = boolean | number | string | undefined;

type DecorationStyle = Readonly<
  | CSSProperties<string | number>
  | (CSSProperties<string | number> & {
      [name: `--${string}`]: number | string | undefined;
    })
>;

/** Allowed HTML/ARIA/data attributes painted on a decoration span or host. */
export type DecorationAttributes = Readonly<
  {
    className?: string;
    style?: DecorationStyle;
  } & {
    [name: `aria-${string}`]: DecorationAttributeValue;
    [name: `data-${string}`]: DecorationAttributeValue;
  }
>;

/** Allowed HTML/ARIA/data/style attributes painted on an element host via `NodeDecoration`. */
export type NodeDecorationAttributes = Readonly<
  {
    style?: DecorationStyle;
  } & {
    [name: `aria-${string}`]: DecorationAttributeValue;
    [name: `data-${string}`]: DecorationAttributeValue;
  }
>;

/** Element-level transient attribute/style decoration painted directly on a mounted element DOM host. */
export type NodeDecoration = Readonly<{
  at: Path;
  attributes: NodeDecorationAttributes;
  key: string;
  kind: 'node';
  root?: RootKey;
}>;

/** Valid HTML host element tags for block-level widget and replace decorations. */
export type DecorationBlockTag = 'div' | 'li' | 'span' | 'tr';

/** Inline text-slice highlight decoration (default when `kind` is omitted). */
export type MarkDecoration = Readonly<{
  attributes: DecorationAttributes;
  key: string;
  kind?: 'mark';
  range: Range;
}>;

/** Standalone atomic range treated as indivisible by caret navigation and editing. */
export type AtomicDecoration = Readonly<{
  key: string;
  kind: 'atomic';
  range: Range;
}>;

/** Inline transient widget anchored at a collapsed `Point`. */
export type InlineWidgetDecoration<TWidget = never> = Readonly<{
  at: Point;
  attributes?: DecorationAttributes;
  block?: false;
  key: string;
  kind: 'widget';
  render: () => TWidget;
  /**
   * Caret affinity and sort order at `at`. Negative renders before the caret;
   * `>= 0` (default `1`) renders after the caret. Multiple widgets sort ascending.
   */
  side?: number;
  /**
   * Optional equality token capturing all inputs to `render`. When set and
   * `Object.is(prev.value, next.value)` holds, the compiled widget is reused.
   */
  value?: unknown;
}>;

/** Block-level transient widget anchored before or after a block `Path`. */
export type BlockWidgetDecoration<TWidget = never> = Readonly<{
  /** HTML host tag for valid container nesting (e.g. `'tr'` inside `<tbody>`). Defaults to `'div'`. */
  as?: DecorationBlockTag;
  at: Path;
  attributes?: DecorationAttributes;
  block: true;
  key: string;
  kind: 'widget';
  render: () => TWidget;
  root?: RootKey;
  /**
   * Placement relative to the target block and sort order. Negative renders
   * before the block; `>= 0` (default `1`) renders after. Sorts ascending.
   */
  side?: number;
  /**
   * Optional equality token capturing all inputs to `render`. When set and
   * `Object.is(prev.value, next.value)` holds, the compiled widget is reused.
   */
  value?: unknown;
}>;

/** Inline or block widget decoration. */
export type WidgetDecoration<TWidget = never> =
  | BlockWidgetDecoration<TWidget>
  | InlineWidgetDecoration<TWidget>;

/** Inline replace decoration hiding a single-block text-only `Range` with an optional widget. */
export type InlineReplaceDecoration<TWidget = never> = Readonly<{
  attributes?: DecorationAttributes;
  block?: false;
  key: string;
  kind: 'replace';
  range: Range;
  /** Optional replacement widget; omit to hide the range cleanly. */
  render?: () => TWidget;
  /**
   * Optional equality token capturing all inputs to `render`. When set and
   * `Object.is(prev.value, next.value)` holds, the compiled replace is reused.
   */
  value?: unknown;
}>;

/** Reason a `BlockReplaceDecoration` fold is asked to materialize/unfold. */
export type BlockReplaceMaterializeReason =
  | 'background'
  | 'copy'
  | 'drag'
  | 'focus'
  | 'paste'
  | 'programmatic'
  | 'selection';

/** Payload passed to `BlockReplaceDecoration.onMaterialize` when a collapsed fold is revealed. */
export type BlockReplaceMaterializePayload = Readonly<{
  range?: Range;
  reason: BlockReplaceMaterializeReason;
}>;

/** Copy behavior for a folded or hidden block replace range. */
export type BlockReplaceCopyPolicy = 'exclude' | 'model';

/** DOMCoverage reason reported for a folded or hidden block replace range. */
export type BlockReplaceCoverageReason = 'app-collapse' | 'app-hidden';

/** Block replace decoration folding one block or a contiguous sibling block range `[from..to]`. */
export type BlockReplaceDecoration<TWidget = never> = Readonly<{
  /** HTML host tag for valid container nesting (e.g. `'tr'` inside `<tbody>`). Defaults to `'div'`. */
  as?: DecorationBlockTag;
  attributes?: DecorationAttributes;
  block: true;
  /** Clipboard policy across this hidden range (`'model'` default for folds; `'exclude'` for excluded conditional branches). */
  copyPolicy?: BlockReplaceCopyPolicy;
  /** DOMCoverage reason (`'app-collapse'` default for user folds; `'app-hidden'` for non-user-unfoldable hidden branches). */
  coverageReason?: BlockReplaceCoverageReason;
  from: Path;
  key: string;
  kind: 'replace';
  /** Optional callback invoked when DOMCoverage or search reveal asks to unfold this block range. */
  onMaterialize?: (payload: BlockReplaceMaterializePayload) => void;
  /** Optional replacement widget; omit to hide the block range cleanly. */
  render?: () => TWidget;
  root?: RootKey;
  /** Inclusive ending sibling block path. Defaults to `from` (single-block fold). */
  to?: Path;
  /**
   * Optional equality token capturing all inputs to `render`. When set and
   * `Object.is(prev.value, next.value)` holds, the compiled replace is reused.
   */
  value?: unknown;
}>;

/** Inline or block replace decoration. */
export type ReplaceDecoration<TWidget = never> =
  | BlockReplaceDecoration<TWidget>
  | InlineReplaceDecoration<TWidget>;

/**
 * Covariant decoration union. Defaults to headless-safe `TWidget = never` in
 * core entrypoints and specializes to `ReactNode` in React entrypoints.
 */
export type Decoration<TWidget = never> =
  | AtomicDecoration
  | MarkDecoration
  | NodeDecoration
  | ReplaceDecoration<TWidget>
  | WidgetDecoration<TWidget>;

/** Refresh payload passed by a `DecorationSource` observer to invalidate entries. */
export type DecorationRefresh = Readonly<{
  /** Drop cached entries for this source without invoking `read`. */
  clear?: boolean;
  nodeKeys: 'all' | readonly NodeKey[];
}>;

/**
 * Transient decoration source mounted on an `<EditorRoot>` or compiled from a
 * Plate plugin. Covariant in `TWidget` so headless sources assign directly to
 * React decoration lists.
 */
export type DecorationSource<E = Editor, TWidget = never> = Readonly<{
  id: string;
  /** Attach external ownership before the source's first mounted read. */
  observe?: (context: {
    editor: E;
    refresh: (input: DecorationRefresh) => void;
  }) => () => void;
  read: (context: {
    editor: E;
    entry: NodeEntry;
  }) => ReadonlyArray<Decoration<TWidget>>;
}>;
